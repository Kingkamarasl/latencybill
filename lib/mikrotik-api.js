/**
 * MikroTik RouterOS API client
 * -----------------------------
 * Implements the RouterOS binary API protocol over TCP (default port 8728).
 *
 * Protocol notes (why this file looks the way it does):
 *   - Sentences are sequences of length-prefixed words terminated by an
 *     EMPTY word (length 0).
 *   - Command tags use ".tag=<n>" (NOT "=tag="); replies echo ".tag=<n>".
 *   - Replies: "!re" (data record, 0..n), "!done" (final, may carry attrs),
 *     "!trap" (command error), "!fatal" (session error → connection dies).
 *   - RouterOS v7 login is challenge-response:
 *       1) client sends /login                → server returns =ret=<hex challenge>
 *       2) client sends /login =name=... =password=00<md5(hex2bin(ret) + plain)>
 *     RouterOS v6 (pre-6.43) accepts a plain password on the first /login.
 *
 * Usage:
 *   const MikroTikAPI = require('./lib/mikrotik-api');
 *   const result = await MikroTikAPI.withConnection(
 *     { host, port: 8728, user, password },
 *     async (api) => api.cmd(['/system/resource/print'])
 *   );  // pooled + retried; result.records holds ALL rows
 */

const net = require('net');
const crypto = require('crypto');

const IDLE_TTL_MS = 60000;

class MikroTikAPI {
  constructor({ host, port = 8728, user, password, timeout = 5000 }) {
    this.host = host;
    this.port = port;
    this.user = user;
    this.password = password;
    this.timeout = timeout;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.currentSentence = [];
    this.pending = new Map();    // tag -> { records, resolve, reject, timer, done }
    this.listeners = new Map();  // tag -> onRecord(attributes) for continuous cmds
    this.tag = 0;
    this.connected = false;
    this.loggedIn = false;
  }

  // ------------------------------------------------------------------ codec

  /**
   * Encode one word: length-prefixed UTF-8 bytes.
   * Length encoding: <128: 1 byte; <16384: 0x80|hi,lo; <2^21: 0xc0|3 bytes;
   * <2^28: 0xe0|4 bytes; else 0xf0 + 4 bytes.
   */
  static encodeWord(str) {
    const buf = Buffer.from(str, 'utf8');
    const len = buf.length;
    let header;
    if (len <= 0x7f) {
      header = Buffer.from([len]);
    } else if (len <= 0x3fff) {
      header = Buffer.from([0x80 | (len >> 8), len & 0xff]);
    } else if (len <= 0x1fffff) {
      header = Buffer.from([0xc0 | (len >> 16), (len >> 8) & 0xff, len & 0xff]);
    } else if (len <= 0xfffffff) {
      header = Buffer.from([0xe0 | (len >> 24), (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
    } else {
      header = Buffer.from([0xf0, (len >>> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
    }
    return Buffer.concat([header, buf]);
  }

  /** Encode a full sentence (array of words) with the empty-word terminator. */
  static encodeSentence(words) {
    return Buffer.concat([...words.map((w) => MikroTikAPI.encodeWord(w)), Buffer.from([0])]);
  }

  /** Read a word length header at offset; returns { len, headerLen } or null if incomplete. */
  static readLen(buffer, offset) {
    if (offset >= buffer.length) return null;
    const first = buffer[offset];
    if ((first & 0x80) === 0x00) return { len: first, headerLen: 1 };
    if ((first & 0xc0) === 0x80) {
      if (offset + 2 > buffer.length) return null;
      return { len: ((first & 0x3f) << 8) | buffer[offset + 1], headerLen: 2 };
    }
    if ((first & 0xe0) === 0xc0) {
      if (offset + 3 > buffer.length) return null;
      return { len: ((first & 0x1f) << 16) | (buffer[offset + 1] << 8) | buffer[offset + 2], headerLen: 3 };
    }
    if ((first & 0xf0) === 0xe0) {
      if (offset + 4 > buffer.length) return null;
      return { len: ((first & 0x0f) << 24) | (buffer[offset + 1] << 16) | (buffer[offset + 2] << 8) | buffer[offset + 3], headerLen: 4 };
    }
    if ((first & 0xf8) === 0xf0) {
      if (offset + 5 > buffer.length) return null;
      return { len: ((buffer[offset + 1] << 24) | (buffer[offset + 2] << 16) | (buffer[offset + 3] << 8) | buffer[offset + 4]) >>> 0, headerLen: 5 };
    }
    return null; // invalid encoding
  }

  // -------------------------------------------------------------- lifecycle

  connect() {
    return new Promise((resolve, reject) => {
      this.socket = new net.Socket();
      this.socket.setTimeout(this.timeout);

      const onError = (err) => {
        this.connected = false;
        reject(err);
      };

      this.socket.once('connect', () => {
        this.connected = true;
        this.socket.setTimeout(0); // command-level timeouts instead
        this.socket.removeListener('error', onError);
        this.socket.on('error', (err) => {
          // After connect, errors surface via 'close' (pending rejected there)
          if (!this.connected) reject(err);
        });
        resolve();
      });

      this.socket.once('error', onError);
      this.socket.once('timeout', () => {
        this.socket.destroy(onError(new Error('Connect timed out')));
      });

      this.socket.on('data', (data) => {
        this.buffer = Buffer.concat([this.buffer, data]);
        this._parseBuffer();
      });

      this.socket.on('close', () => {
        this.connected = false;
        this.loggedIn = false;
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('Socket closed'));
        }
        this.pending.clear();
        this.listeners.clear();
      });

      this.socket.connect(this.port, this.host);
    });
  }

  close() {
    if (this.socket) {
      this.socket.removeAllListeners('data');
      this.socket.end();
      this.socket.destroy();
      this.socket = null;
    }
    this.connected = false;
  }

  // ---------------------------------------------------------------- commands

  /**
   * Send a command sentence and wait for completion.
   * Resolves { type: 'final'|'trap', records: [...], attributes: {...} }:
   *   - records: ALL '!re' rows (empty for commands without output)
   *   - attributes: first record merged with '!done' attributes (back-compat)
   *   - type 'trap': command error; attributes.message explains it
   * Rejects on '!fatal', timeout, or closed socket.
   */
  cmd(words) {
    return new Promise((resolve, reject) => {
      if (!this.socket || !this.connected) {
        reject(new Error('Not connected'));
        return;
      }
      const tag = String(++this.tag);
      const sentence = [...words, `.tag=${tag}`];

      const entry = {
        records: [],
        done: false,
        resolve,
        reject,
        timer: setTimeout(() => {
          const p = this.pending.get(tag);
          if (p && !p.done) {
            p.done = true;
            this.pending.delete(tag);
            reject(new Error(`Command timed out: ${words[0]}`));
          }
        }, this.timeout)
      };
      this.pending.set(tag, entry);
      this.socket.write(MikroTikAPI.encodeSentence(sentence));
    });
  }

  /**
   * Start a continuous command (e.g. ['/ip/hotspot/active/listen']).
   * onRecord is called for every '!re'. Resolves { cancel() }.
   */
  async listen(words, onRecord) {
    if (!this.socket || !this.connected) throw new Error('Not connected');
    const tag = String(++this.tag);
    this.listeners.set(tag, onRecord);
    this.socket.write(MikroTikAPI.encodeSentence([...words, `.tag=${tag}`]));
    return {
      tag,
      cancel: async () => {
        this.listeners.delete(tag);
        if (this.socket && this.connected) {
          try { await this.cmd(['/cancel', `=tag=${tag}`]); } catch (_) {}
        }
      }
    };
  }

  /**
   * Login. Handles RouterOS v7 challenge-response and v6 plain passwords.
   * Resolves { success: boolean, error?: string } — never throws.
   */
  async login() {
    try {
      // Step 1: bare /login — v7 answers with the challenge in =ret=
      let first;
      try {
        first = await this.cmd(['/login']);
      } catch (_) {
        first = null; // some v6 builds dislike a bare /login; fall through to plain
      }

      const challenge = first && first.attributes && first.attributes.ret;
      if (challenge) {
        const challengeBytes = Buffer.from(String(challenge), 'hex');
        if (challengeBytes.length === 0 || challengeBytes.length * 2 !== String(challenge).length) {
          return { success: false, error: 'Malformed login challenge from router' };
        }
        const md5 = crypto.createHash('md5');
        md5.update(Buffer.concat([challengeBytes, Buffer.from(String(this.password), 'utf8')]));
        const response = '00' + md5.digest('hex');

        const second = await this.cmd(['/login', `=name=${this.user}`, `=password=${response}`]);
        if (second.type === 'final') {
          this.loggedIn = true;
          return { success: true };
        }
        return { success: false, error: second.attributes.message || 'Login failed (bad credentials?)' };
      }

      if (first && first.type === 'final') {
        // Router accepted a bare /login (unusual) — try plain anyway below
      }

      // v6 fallback: plain password on first attempt
      const plain = await this.cmd(['/login', `=name=${this.user}`, `=password=${this.password}`]);
      if (plain.type === 'final') {
        this.loggedIn = true;
        return { success: true };
      }
      return { success: false, error: plain.attributes.message || 'Login failed' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  // ----------------------------------------------------------------- parsing

  _parseBuffer() {
    while (this.buffer.length > 0) {
      const h = MikroTikAPI.readLen(this.buffer, 0);
      if (!h) return; // incomplete header, wait for more data

      if (h.len === 0) {
        // Empty word terminates the sentence
        this.buffer = this.buffer.slice(h.headerLen);
        const sentence = this.currentSentence;
        this.currentSentence = [];
        this._dispatch(sentence);
        continue;
      }

      if (this.buffer.length < h.headerLen + h.len) return; // incomplete word

      this.currentSentence.push(
        this.buffer.toString('utf8', h.headerLen, h.headerLen + h.len)
      );
      this.buffer = this.buffer.slice(h.headerLen + h.len);
    }
  }

  _dispatch(words) {
    if (words.length === 0) return;
    const type = words[0];
    let tag = null;
    const attributes = {};
    for (const w of words.slice(1)) {
      if (w.startsWith('.tag=')) {
        tag = w.slice(5);
      } else if (w.startsWith('=')) {
        const eq = w.indexOf('=', 1);
        if (eq > 0) attributes[w.slice(1, eq)] = w.slice(eq + 1);
        else attributes[w.slice(1)] = '';
      }
    }

    const pending = tag !== null ? this.pending.get(tag) : null;

    if (type === '!re') {
      if (pending) {
        pending.records.push(attributes);
      } else if (tag !== null && this.listeners.has(tag)) {
        try { this.listeners.get(tag)(attributes); } catch (_) {}
      }
      return;
    }

    if (type === '!done') {
      if (pending && !pending.done) {
        pending.done = true;
        clearTimeout(pending.timer);
        this.pending.delete(tag);
        pending.resolve({
          type: 'final',
          records: pending.records,
          // Back-compat: single-record callers read result.attributes
          attributes: { ...(pending.records[0] || {}), ...attributes }
        });
      }
      return;
    }

    if (type === '!trap') {
      if (pending && !pending.done) {
        pending.done = true;
        clearTimeout(pending.timer);
        this.pending.delete(tag);
        pending.resolve({ type: 'trap', records: pending.records, attributes, message: attributes.message });
      }
      return;
    }

    if (type === '!fatal') {
      if (pending && !pending.done) {
        pending.done = true;
        clearTimeout(pending.timer);
        this.pending.delete(tag);
        pending.reject(new Error(attributes.message || 'Fatal API error'));
      }
      this.close();
    }
  }
}

// ---------------------------------------------------------------------------
// Connection pool + retries
// ---------------------------------------------------------------------------
const idleConnections = new Map(); // key -> { api, timer }

function poolKey(opts) {
  return `${opts.host}:${opts.port || 8728}:${opts.user}`;
}

async function acquireConnection(opts) {
  const key = poolKey(opts);
  const cached = idleConnections.get(key);
  if (cached) {
    idleConnections.delete(key);
    clearTimeout(cached.timer);
    if (cached.api.connected) return cached.api;
    try { cached.api.close(); } catch (_) {}
  }
  const api = new MikroTikAPI(opts);
  await api.connect();
  const login = await api.login();
  if (!login.success) {
    api.close();
    throw new Error(login.error || 'RouterOS API login failed');
  }
  return api;
}

function releaseConnection(opts, api) {
  if (!api.connected) return;
  const key = poolKey(opts);
  const timer = setTimeout(() => {
    idleConnections.delete(key);
    try { api.close(); } catch (_) {}
  }, IDLE_TTL_MS);
  if (timer.unref) timer.unref();
  idleConnections.set(key, { api, timer });
}

/**
 * Run fn(api) on a pooled, logged-in connection. On failure the connection
 * is discarded and the whole connect+login+fn sequence is retried with
 * backoff (default: 2 retries).
 */
async function withConnection(opts, fn, { retries = 2 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let api = null;
    try {
      api = await acquireConnection(opts);
      const result = await fn(api);
      releaseConnection(opts, api);
      return result;
    } catch (err) {
      lastErr = err;
      if (api) { try { api.close(); } catch (_) {} }
      const cached = idleConnections.get(poolKey(opts));
      if (cached) { clearTimeout(cached.timer); idleConnections.delete(poolKey(opts)); }
      if (attempt < retries) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

MikroTikAPI.withConnection = withConnection;

module.exports = MikroTikAPI;
