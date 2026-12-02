/**
 * RADIUS CoA / Disconnect client
 * ------------------------------
 * Sends RADIUS Disconnect-Request and CoA-Request packets to MikroTik NAS
 * devices and correlates the ACK/NAK replies.
 *
 * MikroTik specifics that shape this design:
 *  - RouterOS `/radius incoming` only accepts CoA/Disconnect packets whose
 *    UDP SOURCE port is 3799. All requests therefore go out from a single
 *    shared socket bound to COA_PORT (default 3799) — never ephemeral ports.
 *  - Replies (Disconnect-ACK/NAK, CoA-ACK/NAK) arrive back on that socket
 *    and are matched to requests by NAS address + packet identifier.
 *  - A NAK is final (e.g. session no longer exists) and is NOT retried;
 *    a timeout IS retried (UDP loss), up to `retries` attempts.
 *
 * Used by both the REST API and the expiry cron job.
 */

const dgram = require('dgram');
const radius = require('radius');
const path = require('path');

// Load MikroTik dictionary for Vendor-Specific attributes
radius.add_dictionary(path.join(__dirname, '..', 'dictionary.mikrotik'));
radius.load_dictionaries();

const DEFAULT_SECRET = process.env.RADIUS_SECRET || 'testing123';

const config = {
  // RouterOS requires the CoA/DM SOURCE port to be 3799 and listens on the
  // same port; both default to COA_PORT. targetPort is separately settable
  // for tests against a fake NAS.
  port: parseInt(process.env.COA_PORT, 10) || 3799,
  targetPort: parseInt(process.env.COA_PORT, 10) || 3799,
  retries: parseInt(process.env.COA_RETRIES, 10) || 3,
  timeoutMs: parseInt(process.env.COA_TIMEOUT_MS, 10) || 1500,
};

let socket = null;
let socketReady = null;
// key: `${nasIp}:${identifier}` -> { resolve, timer, secret }
const pending = new Map();

function handleMessage(msg, rinfo) {
  // We cannot know the identifier without decoding, and decoding needs the
  // per-NAS secret — so try the (few) pending requests for this NAS address.
  let settled = false;
  for (const [key, entry] of pending) {
    if (!key.startsWith(`${rinfo.address}:`)) continue;
    let reply;
    try {
      reply = radius.decode({ packet: msg, secret: entry.secret });
    } catch (_) {
      continue; // wrong secret for this entry, try the next
    }
    if (key !== `${rinfo.address}:${reply.identifier}`) continue;
    clearTimeout(entry.timer);
    pending.delete(key);
    settled = true;
    entry.resolve(reply.code);
    break;
  }
  if (!settled) {
    try {
      console.log(`[CoA] Unmatched packet from ${rinfo.address}:${rinfo.port} (${msg.length} bytes)`);
    } catch (_) {}
  }
}

function getSocket() {
  if (socketReady) return socketReady;
  socketReady = new Promise((resolve, reject) => {
    socket = dgram.createSocket({ type: 'udp4', reuseAddr: false });
    socket.on('error', (err) => {
      console.error(`❌ CoA socket error: ${err.message}`);
      try { socket.close(); } catch (_) {}
      socket = null;
      socketReady = null;
      // Fail all in-flight requests
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.resolve(null);
      }
      pending.clear();
      reject(err);
    });
    socket.on('message', handleMessage);
    socket.bind(config.port, () => {
      resolve(socket);
    });
  });
  return socketReady;
}

/** Explicitly bind the shared socket at startup (fails fast on port conflicts). */
async function initCoaSocket() {
  await getSocket();
  console.log(`🔄 CoA/Disconnect socket bound on UDP ${config.port} (source port required by RouterOS)`);
}

function closeCoaSocket() {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer);
    entry.resolve(null);
  }
  pending.clear();
  if (socket) {
    try { socket.close(); } catch (_) {}
    socket = null;
  }
  socketReady = null;
}

/** Override config (tests). Closes any bound socket so changes take effect. */
function configure(overrides = {}) {
  closeCoaSocket();
  Object.assign(config, overrides);
}

function attemptOnce(sock, { code, session, secret, identifier, attributes }) {
  return new Promise((resolve) => {
    let packet;
    try {
      packet = radius.encode({ code, identifier, attributes, secret });
    } catch (err) {
      resolve(null);
      return;
    }

    const key = `${session.nas_ip}:${identifier}`;
    const timer = setTimeout(() => {
      pending.delete(key);
      resolve(null); // timeout
    }, config.timeoutMs);

    pending.set(key, { resolve, timer, secret });

    sock.send(packet, 0, packet.length, config.targetPort, session.nas_ip, (err) => {
      if (err) {
        clearTimeout(timer);
        pending.delete(key);
        resolve(null);
      }
    });
  });
}

/**
 * Core sender: retries on timeout, never on NAK.
 * Resolves true only when the NAS answered with the expected ACK.
 */
async function sendNasRequest({ code, ackCode, nakCode, session, extraAttributes = [] }) {
  if (!session || !session.nas_ip || !session.session_id) return false;

  let sock;
  try {
    sock = await getSocket();
  } catch (_) {
    return false;
  }

  const secret = session.radius_secret || DEFAULT_SECRET;
  // Same identifier across retries: it is the same logical request, and a
  // late ACK from an earlier attempt still correlates.
  const identifier = Math.floor(Math.random() * 256);

  const attributes = [
    ['User-Name', session.username || ''],
    ['Calling-Station-Id', session.calling_station_id || ''],
    ['NAS-IP-Address', session.nas_ip],
    ['Acct-Session-Id', session.session_id],
    ...extraAttributes
  ].filter(([, value]) => value !== '' && value !== undefined && value !== null);

  for (let attempt = 1; attempt <= Math.max(1, config.retries); attempt++) {
    const replyCode = await attemptOnce(sock, { code, session, secret, identifier, attributes });
    if (replyCode === ackCode) return true;
    if (replyCode === nakCode) return false; // NAK is final — don't retry
    // null (timeout/encode error) → retry
  }
  return false;
}

/**
 * Send a RADIUS Disconnect-Request to kick a user session.
 * @param {Object} session - { nas_ip, session_id, calling_station_id, username, radius_secret }
 * @returns {Promise<boolean>} true only if the NAS answered Disconnect-ACK
 */
async function sendDisconnectRequest(session) {
  return sendNasRequest({
    code: 'Disconnect-Request',
    ackCode: 'Disconnect-ACK',
    nakCode: 'Disconnect-NAK',
    session
  });
}

/**
 * Send a RADIUS CoA-Request to change session attributes (e.g. rate-limit).
 * @param {Object} session - { nas_ip, session_id, calling_station_id, username, radius_secret }
 * @param {string} rateLimit - e.g. "5120k/1024k"
 * @returns {Promise<boolean>} true only if the NAS answered CoA-ACK
 */
async function sendCoARequest(session, rateLimit) {
  const extraAttributes = rateLimit
    ? [['Vendor-Specific', 'Mikrotik', [['Mikrotik-Rate-Limit', rateLimit]]]]
    : [];
  return sendNasRequest({
    code: 'CoA-Request',
    ackCode: 'CoA-ACK',
    nakCode: 'CoA-NAK',
    session,
    extraAttributes
  });
}

module.exports = {
  sendDisconnectRequest,
  sendCoARequest,
  initCoaSocket,
  closeCoaSocket,
  configure
};
