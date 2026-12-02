/**
 * MikroTik RouterOS API client (lightweight)
 * --------------------------------------------
 * Implements the RouterOS API protocol over TCP (port 8728).
 * Supports login and simple /print commands for health monitoring.
 *
 * Usage:
 *   const api = new MikroTikAPI({ host, port, user, password });
 *   await api.connect();
 *   await api.login();
 *   const resource = await api.cmd('/system/resource/print');
 *   await api.close();
 */

const net = require('net');

class MikroTikAPI {
  constructor({ host, port = 8728, user, password, timeout = 5000 }) {
    this.host = host;
    this.port = port;
    this.user = user;
    this.password = password;
    this.timeout = timeout;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.pending = new Map();
    this.tag = 0;
    this.connected = false;
    this.loggedIn = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.socket = new net.Socket();
      this.socket.setTimeout(this.timeout);
      this.socket.setEncoding(null); // binary mode

      this.socket.on('connect', () => {
        this.connected = true;
        resolve();
      });

      this.socket.on('error', (err) => {
        this.connected = false;
        reject(err);
      });

      this.socket.on('data', (data) => {
        this.buffer = Buffer.concat([this.buffer, data]);
        this._parseBuffer();
      });

      this.socket.on('close', () => {
        this.connected = false;
        this.loggedIn = false;
        // Reject any pending requests
        for (const [, { reject }] of this.pending) {
          reject(new Error('Socket closed'));
        }
        this.pending.clear();
      });

      this.socket.connect(this.port, this.host);
    });
  }

  /**
   * Encode a word for RouterOS API: .len=X<data>
   * Length is encoded as:
   *  0-127: 1 byte
   *  128-16383: 2 bytes
   *  16384-2097151: 3 bytes
   *  2097152-268435455: 4 bytes
   *  larger: 5 bytes (0x10 + 4 bytes big-endian)
   */
  static encodeWord(str) {
    const buf = Buffer.from(str, 'utf8');
    const len = buf.length;
    const out = [];

    if (len <= 0x7f) {
      out.push(len);
    } else if (len <= 0x3fff) {
      out.push(0x80 | (len >> 8), len & 0xff);
    } else if (len <= 0x1fffff) {
      out.push(0xc0 | (len >> 16), (len >> 8) & 0xff, len & 0xff);
    } else if (len <= 0xfffffff) {
      out.push(0xe0 | (len >> 24), (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff);
    } else {
      out.push(0x10, (len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff);
    }

    return Buffer.concat([Buffer.from(out), buf]);
  }

  /**
   * Decode words from buffer. Returns array of decoded strings and remaining buffer.
   */
  static decodeWords(buffer) {
    const words = [];
    let offset = 0;

    while (offset < buffer.length) {
      const first = buffer[offset];
      let len, bytesConsumed;

      if ((first & 0x80) === 0x00) {
        len = first;
        bytesConsumed = 1;
      } else if ((first & 0xc0) === 0x80) {
        len = ((first & 0x3f) << 8) | buffer[offset + 1];
        bytesConsumed = 2;
      } else if ((first & 0xe0) === 0xc0) {
        len = ((first & 0x1f) << 16) | (buffer[offset + 1] << 8) | buffer[offset + 2];
        bytesConsumed = 3;
      } else if ((first & 0xf0) === 0xe0) {
        len = ((first & 0x0f) << 24) | (buffer[offset + 1] << 16) | (buffer[offset + 2] << 8) | buffer[offset + 3];
        bytesConsumed = 4;
      } else if ((first & 0xf8) === 0xf0) {
        // 5-byte length
        len = ((buffer[offset + 1] << 24) | (buffer[offset + 2] << 16) | (buffer[offset + 3] << 8) | buffer[offset + 4]) >>> 0;
        bytesConsumed = 5;
      } else {
        // Invalid encoding
        break;
      }

      if (offset + bytesConsumed + len > buffer.length) {
        break; // incomplete word
      }

      words.push(buffer.slice(offset + bytesConsumed, offset + bytesConsumed + len).toString('utf8'));
      offset += bytesConsumed + len;
    }

    return { words, remaining: buffer.slice(offset) };
  }

  /**
   * Send a command sentence (array of words) and wait for the final response.
   * Returns parsed response: { type: 'final'|'error', attributes: { key: value } }
   */
  cmd(words) {
    return new Promise((resolve, reject) => {
      if (!this.socket || !this.connected) {
        reject(new Error('Not connected'));
        return;
      }

      const tag = String(++this.tag);
      const sentence = [...words, `=tag=${tag}`];

      // Build the encoded sentence
      const parts = sentence.map((w) => MikroTikAPI.encodeWord(w));
      const data = Buffer.concat(parts);

      this.socket.write(data);

      this.pending.set(tag, { resolve, reject, words: [], done: false });

      // Timeout for this command
      setTimeout(() => {
        const pending = this.pending.get(tag);
        if (pending && !pending.done) {
          this.pending.delete(tag);
          reject(new Error(`Command timed out: ${words[0]}`));
        }
      }, this.timeout);
    });
  }

  async login() {
    // RouterOS v7 uses token-based login:
    // 1. Send /login with no password -> get challenge
    // 2. Send /login with password=00<md5(challenge+password)>
    // For simplicity, try plain password first (works if API allows it)
    try {
      const resp = await this.cmd(['/login', `=name=${this.user}`, `=password=${this.password}`]);
      if (resp.type === 'final') {
        this.loggedIn = true;
        return { success: true };
      }
      if (resp.type === 'error') {
        // If plain login fails, try token-based (challenge-response)
        const challengeResp = await this.cmd(['/login']);
        if (challengeResp.type === 'final' && challengeResp.attributes.ret) {
          // Contains challenge in =ret=
          const challenge = challengeResp.attributes.ret;
          const crypto = require('crypto');
          const md5 = crypto.createHash('md5');
          md5.update(Buffer.concat([Buffer.from([0x00]), Buffer.from(challenge, 'utf8'), Buffer.from(this.password, 'utf8')]));
          const response = '00' + md5.digest('hex');
          const resp2 = await this.cmd(['/login', `=name=${this.user}`, `=password=${response}`]);
          if (resp2.type === 'final') {
            this.loggedIn = true;
            return { success: true };
          }
        }
        return { success: false, error: resp.message || 'Login failed' };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
    return { success: false, error: 'Unexpected login response' };
  }

  close() {
    if (this.socket) {
      this.socket.end();
      this.socket.destroy();
    }
  }

  _parseBuffer() {
    let keepParsing = true;
    while (keepParsing && this.buffer.length > 0) {
      const { words, remaining } = MikroTikAPI.decodeWords(this.buffer);

      if (words.length === 0) {
        keepParsing = false;
        continue;
      }

      this.buffer = remaining;

      // First word indicates the type
      const type = words[0];
      const rest = words.slice(1);

      // Check if this is a final/trap/done
      if (type === '!done' || type === '!trap' || type === '!re' || type === '!fatal') {
        const tagIndex = rest.findIndex((w) => w.startsWith('=tag='));
        let tag = null;
        if (tagIndex >= 0) {
          tag = rest[tagIndex].slice(5);
          rest.splice(tagIndex, 1);
        }

        const attributes = {};
        for (const w of rest) {
          const eq = w.indexOf('=');
          if (eq > 0) {
            attributes[w.slice(1, eq)] = w.slice(eq + 1);
          } else if (w.startsWith('=')) {
            attributes[w.slice(1)] = '';
          }
        }

        const pending = this.pending.get(tag);
        if (pending) {
          this.pending.delete(tag);
          pending.done = true;

          if (type === '!done' || type === '!re') {
            pending.resolve({ type: 'final', attributes });
          } else {
            pending.reject(new Error(attributes.message || `API error: ${type}`));
          }
        }
        continue;
      }

      // !re is a data record - store as attribute set
      if (type === '!re') {
        const attributes = {};
        for (const w of rest) {
          const eq = w.indexOf('=');
          if (eq > 0) {
            attributes[w.slice(1, eq)] = w.slice(eq + 1);
          } else if (w.startsWith('=')) {
            attributes[w.slice(1)] = '';
          }
        }

        // Find any pending tag (there might not be one for streaming data)
        // For streaming !re without tag, we store in lastRecords
        if (!this.lastRecords) this.lastRecords = [];
        this.lastRecords.push(attributes);
      }
    }
  }
}

module.exports = MikroTikAPI;
