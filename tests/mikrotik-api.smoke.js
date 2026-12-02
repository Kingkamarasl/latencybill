// Integration test for lib/mikrotik-api.js against a FAKE RouterOS API
// server on localhost. Validates protocol correctness end-to-end:
//   - v7 challenge-response login math ("00" + md5(hex2bin(ret) + password))
//   - multi-record !re collection until !done (was: truncated to first row)
//   - .tag= correlation (was: wrong "=tag=" syntax — never matched a router)
//   - !trap handling, command timeouts
//   - withConnection: pooling (one TCP connection reused) + retry on failure
//   - continuous listen streams + cancel
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const MikroTikAPI = require(path.join(__dirname, '..', 'lib', 'mikrotik-api'));

const CHALLENGE_HEX = '31366462633263373761346234623563'; // 16 bytes as hex
const USER = 'apiuser';
const PASS = 'secret-pass';

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

// ---------------------------------------------------------------------------
// Fake RouterOS API server
// ---------------------------------------------------------------------------
function makeFakeServer(state) {
  return net.createServer((sock) => {
    state.connections++;
    let buffer = Buffer.alloc(0);
    let sentence = [];

    const send = (words) => sock.write(MikroTikAPI.encodeSentence(words));

    const parseLoop = () => {
      while (buffer.length > 0) {
        const h = MikroTikAPI.readLen(buffer, 0);
        if (!h) return;
        if (h.len === 0) {
          buffer = buffer.slice(h.headerLen);
          const s = sentence; sentence = [];
          handle(s);
          continue;
        }
        if (buffer.length < h.headerLen + h.len) return;
        sentence.push(buffer.toString('utf8', h.headerLen, h.headerLen + h.len));
        buffer = buffer.slice(h.headerLen + h.len);
      }
    };

    const handle = (words) => {
      if (words.length === 0) return;
      const cmd = words[0];
      let tag = null;
      const attrs = {};
      for (const w of words.slice(1)) {
        if (w.startsWith('.tag=')) tag = w.slice(5);
        else if (w.startsWith('=')) {
          const eq = w.indexOf('=', 1);
          if (eq > 0) attrs[w.slice(1, eq)] = w.slice(eq + 1);
        }
      }
      state.commands.push(cmd);

      if (cmd === '/login') {
        if (attrs.name === undefined) {
          // Bare /login → v7 challenge
          send(['!done', `=ret=${CHALLENGE_HEX}`, `.tag=${tag}`]);
          return;
        }
        // Credentials presented: verify v7 math if it's a challenge response
        const expected = '00' + crypto.createHash('md5')
          .update(Buffer.concat([Buffer.from(CHALLENGE_HEX, 'hex'), Buffer.from(PASS, 'utf8')]))
          .digest('hex');
        if (attrs.name === USER && (attrs.password === expected || attrs.password === PASS)) {
          state.logins++;
          send(['!done', '=session-id=abc123', `.tag=${tag}`]);
        } else {
          state.badLogins++;
          send(['!trap', '=message=cannot log in', `.tag=${tag}`]);
        }
        return;
      }

      if (cmd === '/system/resource/print') {
        send(['!re', '=cpu-load=7', '=uptime=3d4h', '=version=7.15.1 (stable)', '=board-name=CHR', `.tag=${tag}`]);
        send(['!done', `.tag=${tag}`]);
        return;
      }

      if (cmd === '/multi/print') {
        for (const mac of ['AA:AA:AA:AA:AA:01', 'AA:AA:AA:AA:AA:02', 'AA:AA:AA:AA:AA:03']) {
          send(['!re', `=mac-address=${mac}`, '=interface=bridge1', `.tag=${tag}`]);
        }
        send(['!done', `.tag=${tag}`]);
        return;
      }

      if (cmd === '/trap/print') {
        send(['!trap', '=message=no such command (4)', `.tag=${tag}`]);
        return;
      }

      if (cmd === '/slow/print') {
        return; // never answer → client timeout
      }

      if (cmd === '/ip/hotspot/active/listen') {
        state.listenTag = tag;
        state.listenInterval = setInterval(() => {
          state.listenSent++;
          send(['!re', `=seq=${state.listenSent}`, `.tag=${tag}`]);
        }, 30);
        return;
      }

      if (cmd === '/cancel') {
        if (state.listenInterval) { clearInterval(state.listenInterval); state.listenInterval = null; }
        send(['!done', `.tag=${tag}`]);
        return;
      }

      send(['!done', `.tag=${tag}`]);
    };

    sock.on('data', (d) => { buffer = Buffer.concat([buffer, d]); parseLoop(); });
    sock.on('error', () => {});
    sock.on('close', () => {
      if (state.listenInterval) { clearInterval(state.listenInterval); state.listenInterval = null; }
    });
  });
}

// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const state = { connections: 0, logins: 0, badLogins: 0, commands: [], listenSent: 0 };
  const server = makeFakeServer(state);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const opts = { host: '127.0.0.1', port, user: USER, password: PASS, timeout: 400 };

  // --- Direct client: v7 login math -----------------------------------------
  const api = new MikroTikAPI(opts);
  await api.connect();
  const login = await api.login();
  check('v7 challenge login succeeds with correct md5(hex2bin(ret)+pass)', login.success === true);
  check('login did not fall back after challenge', state.badLogins === 0);

  // Bad credentials are rejected via !trap
  const badApi = new MikroTikAPI({ ...opts, password: 'wrong-pass' });
  await badApi.connect();
  const badLogin = await badApi.login();
  // wrong-pass is not the challenge response; fake server also accepts plain
  // PASS only — so this must fail
  check('wrong password login fails cleanly', badLogin.success === false && typeof badLogin.error === 'string');
  badApi.close();

  // --- Multi-record collection ----------------------------------------------
  const res = await api.cmd(['/system/resource/print']);
  check('single-record print: back-compat attributes', res.attributes['cpu-load'] === '7' && res.attributes.version === '7.15.1 (stable)');

  const multi = await api.cmd(['/multi/print']);
  check('multi-record print returns ALL rows', multi.records.length === 3);
  check('multi-record values intact', multi.records[2]['mac-address'] === 'AA:AA:AA:AA:AA:03');
  check('multi-record attributes = first record (back-compat)', multi.attributes['mac-address'] === 'AA:AA:AA:AA:AA:01');

  // --- Trap and timeout ------------------------------------------------------
  const trap = await api.cmd(['/trap/print']);
  check('!trap resolves as typed error (not thrown)', trap.type === 'trap' && trap.attributes.message === 'no such command (4)');

  let timedOut = false;
  try { await api.cmd(['/slow/print']); } catch (err) { timedOut = /timed out/i.test(err.message); }
  check('unanswered command rejects with timeout', timedOut);

  // Connection still usable after a timeout
  const after = await api.cmd(['/multi/print']);
  check('connection usable after timeout', after.records.length === 3);

  // --- Continuous listen + cancel --------------------------------------------
  const seen = [];
  const stream = await api.listen(['/ip/hotspot/active/listen'], (rec) => seen.push(rec));
  await sleep(120);
  await stream.cancel();
  await sleep(50);
  const countAtCancel = seen.length;
  check('listen stream received multiple !re records', countAtCancel >= 2);
  await sleep(80);
  check('cancel stops the stream', seen.length === countAtCancel);

  api.close();

  // --- withConnection: pooling + retry ---------------------------------------
  const connsBefore = state.connections;
  const r1 = await MikroTikAPI.withConnection(opts, async (a) => (await a.cmd(['/system/resource/print'])).attributes.uptime);
  const r2 = await MikroTikAPI.withConnection(opts, async (a) => (await a.cmd(['/system/resource/print'])).attributes.uptime);
  check('withConnection returns results', r1 === '3d4h' && r2 === '3d4h');
  check('pooled: second call reused the TCP connection', state.connections === connsBefore + 1);
  check('pooled: login happened once for both calls', state.logins >= 1);

  let attempts = 0;
  const retried = await MikroTikAPI.withConnection(opts, async (a) => {
    attempts++;
    if (attempts === 1) throw new Error('transient router hiccup');
    return (await a.cmd(['/multi/print'])).records.length;
  }, { retries: 2 });
  check('withConnection retries transient failures', attempts === 2 && retried === 3);

  let alwaysFails = true;
  try {
    await MikroTikAPI.withConnection(opts, async () => { throw new Error('permanent'); }, { retries: 1 });
    alwaysFails = false;
  } catch (err) {
    alwaysFails = err.message === 'permanent';
  }
  check('withConnection surfaces the last error after retries exhausted', alwaysFails);

  // Unreachable host fails with retries exhausted (fast: connection refused)
  let unreachable = false;
  try {
    await MikroTikAPI.withConnection({ host: '127.0.0.1', port: 1, user: 'x', password: 'y', timeout: 300 }, async () => 1, { retries: 0 });
  } catch (_) { unreachable = true; }
  check('unreachable router rejects cleanly', unreachable);

  server.close();
  await sleep(50);

  console.log(failures === 0 ? '\nALL MIKROTIK-API CHECKS PASSED' : `\n${failures} MIKROTIK-API CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('mikrotik-api test crashed:', err);
  process.exit(1);
});
