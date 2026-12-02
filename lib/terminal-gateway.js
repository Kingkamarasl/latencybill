/**
 * Web Terminal Gateway (Feature 2)
 * --------------------------------
 * WebSocket ↔ SSH bridge to routers: xterm.js in the browser speaks JSON over
 * a WebSocket; this gateway opens an SSH shell on the router (through the
 * WireGuard tunnel IP for adopted routers) and pipes bytes both ways.
 *
 * Safety rails (per the feature spec):
 *   - JWT-authenticated, staff roles only (admin/operator)
 *   - tenant-scoped device resolution happens in the caller-provided hook
 *   - concurrent session caps (per device + global)
 *   - idle timeout closes dead sessions
 *   - every session is recorded (JSONL, in + out) and audited in
 *     terminal_sessions; recordings live on disk under data/terminal-recordings
 *
 * WS protocol (JSON messages):
 *   client → server: {type:'input',data} {type:'resize',cols,rows}
 *   server → client: {type:'output',data} {type:'info',message} {type:'closed',reason}
 */

const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');
const { Client: SshClient } = require('ssh2');
const { decryptSecret } = require('./crypto-service');

const DEFAULTS = {
  maxPerDevice: parseInt(process.env.TERMINAL_MAX_PER_DEVICE, 10) || 2,
  maxGlobal: parseInt(process.env.TERMINAL_MAX_GLOBAL, 10) || 10,
  idleTimeoutSec: parseInt(process.env.TERMINAL_IDLE_SEC, 10) || 600,
  sshPort: parseInt(process.env.TERMINAL_SSH_PORT, 10) || 22,
  recordingDir: process.env.TERMINAL_RECORDING_DIR || path.join(__dirname, '..', 'data', 'terminal-recordings')
};

/** Pure admission check (exported for tests). */
function shouldRejectSession({ deviceCount, globalCount }, limits = DEFAULTS) {
  if (globalCount >= limits.maxGlobal) return 'global-cap';
  if (deviceCount >= limits.maxPerDevice) return 'device-cap';
  return null;
}

/**
 * Attach the terminal gateway to an http.Server.
 *
 * @param {import('http').Server} httpServer
 * @param {Object} deps
 * @param {Function} deps.authenticate  (token) => payload | null   (JWT verify)
 * @param {Function} deps.loadDevice    (deviceId, claims) => device row | null (tenant-checked)
 * @param {import('pg').Pool} deps.pool
 * @param {Function} deps.logAudit      ({deviceId, tenantId, user, sessionId, event}) => void
 */
function attachTerminalGateway(httpServer, { authenticate, loadDevice, pool, logAudit }) {
  const wss = new WebSocketServer({ noServer: true });
  const active = new Map(); // ws -> session state

  httpServer.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (_) {
      socket.destroy();
      return;
    }
    if (url.pathname !== '/api/terminal') {
      socket.destroy();
      return;
    }

    const token = url.searchParams.get('token');
    const deviceId = url.searchParams.get('deviceId');
    const claims = token ? authenticate(token) : null;

    if (!claims || !['admin', 'operator'].includes(claims.role)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      handleConnection(ws, { claims, deviceId, url }).catch((err) => {
        safeSend(ws, { type: 'closed', reason: `gateway error: ${err.message}` });
        try { ws.close(); } catch (_) {}
      });
    });
  });

  async function handleConnection(ws, { claims, deviceId }) {
    // --- Load + authorize device (tenant check inside loadDevice) -----------
    const device = await loadDevice(deviceId, claims);
    if (!device) {
      safeSend(ws, { type: 'closed', reason: 'device not found' });
      return ws.close();
    }
    if (!device.api_username || !device.api_password) {
      safeSend(ws, { type: 'closed', reason: 'device has no RouterOS credentials configured' });
      return ws.close();
    }

    // --- Admission: concurrent caps ------------------------------------------
    let deviceCount = 0;
    for (const s of active.values()) if (s.deviceId === device.id) deviceCount++;
    const rejection = shouldRejectSession({ deviceCount, globalCount: active.size });
    if (rejection) {
      safeSend(ws, { type: 'closed', reason: rejection === 'global-cap'
        ? 'Server terminal capacity reached — try again shortly'
        : 'Too many terminal sessions on this router already' });
      return ws.close();
    }

    // --- Audit row + recording ----------------------------------------------
    fs.mkdirSync(DEFAULTS.recordingDir, { recursive: true });
    const sessionId = require('crypto').randomUUID();
    const recordingPath = path.join(DEFAULTS.recordingDir, `${sessionId}.jsonl`);
    const recStream = fs.createWriteStream(recordingPath, { flags: 'a' });

    await pool.query(`
      INSERT INTO terminal_sessions (id, tenant_id, device_id, started_by, started_by_name, recording_path)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [sessionId, device.tenant_id, device.id, claims.id, claims.username || null, recordingPath]);

    const session = {
      ws, deviceId: device.id, sessionId, recStream,
      ssh: null, stream: null,
      bytesIn: 0, bytesOut: 0,
      idleTimer: null,
      ended: false, endReason: null
    };
    active.set(ws, session);
    safeSend(ws, { type: 'info', message: `Opening SSH to ${device.name} (${sshHost(device)})… session ${sessionId}` });
    if (logAudit) logAudit({ deviceId: device.id, tenantId: device.tenant_id, user: claims.username, sessionId, event: 'terminal_open' });

    // --- SSH connect ----------------------------------------------------------
    const ssh = new SshClient();
    session.ssh = ssh;
    resetIdle(session);

    ssh.on('ready', () => {
      ssh.shell({ term: 'xterm-256color', cols: 80, rows: 24 }, (err, stream) => {
        if (err) return endSession(session, 'error', err.message);
        session.stream = stream;

        stream.on('data', (data) => {
          const text = data.toString('utf8');
          session.bytesOut += Buffer.byteLength(text);
          session.recStream.write(JSON.stringify({ t: Date.now(), dir: 'out', data: text }) + '\n');
          safeSend(ws, { type: 'output', data: text });
        });
        stream.stderr.on('data', (data) => {
          const text = data.toString('utf8');
          session.bytesOut += Buffer.byteLength(text);
          session.recStream.write(JSON.stringify({ t: Date.now(), dir: 'err', data: text }) + '\n');
          safeSend(ws, { type: 'output', data: text });
        });
        stream.on('close', () => endSession(session, 'closed', 'router closed the shell'));
        safeSend(ws, { type: 'info', message: 'Connected. Idle timeout: ' + DEFAULTS.idleTimeoutSec + 's. All input/output is recorded.' });
      });
    });

    ssh.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
      // RouterOS may challenge interactively; answer with the stored password
      try {
        finish(prompts.map(() => decryptSecret(device.api_password)));
      } catch (_) {
        finish(['']);
      }
    });

    ssh.on('error', (err) => endSession(session, 'error', `SSH error: ${err.message}`));
    ssh.on('close', () => endSession(session, session.endReason || 'closed'));

    let sshPassword;
    try {
      sshPassword = decryptSecret(device.api_password);
    } catch (err) {
      return endSession(session, 'error', 'Cannot decrypt stored router credentials');
    }

    ssh.connect({
      host: sshHost(device),
      port: DEFAULTS.sshPort,
      username: device.api_username,
      password: sshPassword,
      tryKeyboard: true,
      readyTimeout: 10000,
      keepaliveInterval: 15000
    });

    // --- WS messages ------------------------------------------------------------
    ws.on('message', (raw) => {
      if (session.ended) return;
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch (_) { return; }
      resetIdle(session);

      if (msg.type === 'input' && typeof msg.data === 'string') {
        session.bytesIn += Buffer.byteLength(msg.data);
        session.recStream.write(JSON.stringify({ t: Date.now(), dir: 'in', data: msg.data }) + '\n');
        if (session.stream) {
          try { session.stream.write(msg.data); } catch (_) {}
        }
      } else if (msg.type === 'resize' && session.stream) {
        const cols = Math.max(20, Math.min(400, parseInt(msg.cols, 10) || 80));
        const rows = Math.max(5, Math.min(200, parseInt(msg.rows, 10) || 24));
        try { session.stream.setWindow(rows, cols, 0, 0); } catch (_) {}
      }
    });

    ws.on('close', () => endSession(session, 'closed', 'browser closed'));
    ws.on('error', () => endSession(session, 'error', 'websocket error'));
  }

  function resetIdle(session) {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => {
      endSession(session, 'idle-timeout', 'idle timeout');
    }, DEFAULTS.idleTimeoutSec * 1000);
    if (session.idleTimer.unref) session.idleTimer.unref();
  }

  async function endSession(session, reason, detail) {
    if (session.ended) return;
    session.ended = true;
    session.endReason = reason;
    if (session.idleTimer) clearTimeout(session.idleTimer);

    if (detail) safeSend(session.ws, { type: 'info', message: detail });
    safeSend(session.ws, { type: 'closed', reason });
    try { session.ws.close(); } catch (_) {}
    if (session.stream) { try { session.stream.close(); } catch (_) {} }
    if (session.ssh) { try { session.ssh.end(); } catch (_) {} }
    try { session.recStream.end(); } catch (_) {}
    active.delete(session.ws);

    try {
      await pool.query(`
        UPDATE terminal_sessions
        SET ended_at = NOW(), end_reason = $1, bytes_to_router = $2, bytes_from_router = $3
        WHERE id = $4
      `, [reason, session.bytesIn, session.bytesOut, session.sessionId]);
    } catch (_) {}
    if (logAudit) {
      logAudit({ deviceId: session.deviceId, sessionId: session.sessionId, event: 'terminal_close', reason });
    }
  }

  function closeAll(reason = 'shutdown') {
    for (const session of [...active.values()]) {
      endSession(session, reason);
    }
  }

  return { wss, closeAll, activeCount: () => active.size };
}

function sshHost(device) {
  return device.wg_enabled && device.wg_tunnel_ip
    ? String(device.wg_tunnel_ip).split('/')[0]
    : String(device.ip_address);
}

function safeSend(ws, obj) {
  try {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
  } catch (_) {}
}

module.exports = { attachTerminalGateway, shouldRejectSession, DEFAULTS };
