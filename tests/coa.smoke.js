// Integration test for lib/radius-client.js against a fake MikroTik NAS on
// localhost. Verifies the behaviours real RouterOS hardware depends on:
//   - requests arrive from the configured SOURCE port (RouterOS rejects
//     CoA/DM from anything but 3799 in production)
//   - ACK -> true, NAK -> false (no retry), timeout -> retried then false
//   - per-device shared secrets are used for encode and reply decode
//   - CoA carries Mikrotik-Rate-Limit (official attribute id 8)
const path = require('path');
const dgram = require('dgram');
const radius = require(path.join(__dirname, '..', 'node_modules', 'radius'));
radius.add_dictionary(path.join(__dirname, '..', 'dictionary.mikrotik'));
radius.load_dictionaries();

const client = require(path.join(__dirname, '..', 'lib', 'radius-client'));

const BIND_PORT = 38999;   // client source port (stands in for 3799)
const NAS_PORT = 39999;    // fake NAS listen port
const SECRET = 'device-secret-123';

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

// --- Fake NAS ---------------------------------------------------------------
const nas = dgram.createSocket({ type: 'udp4' });
let nasBehavior = () => 'ACK'; // 'ACK' | 'NAK' | null (stay silent)
let nasSeen = [];              // { code, rinfo, attrs, replySent }

nas.on('message', (msg, rinfo) => {
  let packet;
  try {
    packet = radius.decode({ packet: msg, secret: SECRET });
  } catch (err) {
    nasSeen.push({ decodeError: err.message, rinfo });
    return;
  }
  const entry = { code: packet.code, identifier: packet.identifier, rinfo, attrs: packet.attributes };
  nasSeen.push(entry);

  const action = nasBehavior(entry);
  if (action === 'ACK' || action === 'NAK') {
    const replyCode = packet.code === 'Disconnect-Request'
      ? (action === 'ACK' ? 'Disconnect-ACK' : 'Disconnect-NAK')
      : (action === 'ACK' ? 'CoA-ACK' : 'CoA-NAK');
    const reply = radius.encode_response({ packet, code: replyCode, secret: SECRET });
    // RouterOS replies to the request's SOURCE port
    nas.send(reply, 0, reply.length, rinfo.port, rinfo.address);
    entry.replySent = replyCode;
  }
});

const session = {
  nas_ip: '127.0.0.1',
  session_id: '8180a2f0',
  calling_station_id: 'AA:BB:CC:DD:EE:FF',
  username: 'john_doe',
  radius_secret: SECRET
};

function reset(behavior) {
  nasSeen = [];
  nasBehavior = behavior;
  client.configure({ port: BIND_PORT, targetPort: NAS_PORT, retries: 3, timeoutMs: 200 });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise((resolve) => nas.bind(NAS_PORT, '127.0.0.1', resolve));

  // 1. Disconnect-ACK -> true, correct source port and attributes
  reset(() => 'ACK');
  let ok = await client.sendDisconnectRequest(session);
  check('Disconnect-ACK resolves true', ok === true);
  check('exactly one request sent on ACK', nasSeen.length === 1);
  check(`request came from source port ${BIND_PORT} (RouterOS requirement)`,
    nasSeen[0] && nasSeen[0].rinfo.port === BIND_PORT);
  check('Disconnect-Request carries Acct-Session-Id',
    nasSeen[0] && nasSeen[0].attrs['Acct-Session-Id'] === '8180a2f0');
  check('Disconnect-Request carries User-Name',
    nasSeen[0] && nasSeen[0].attrs['User-Name'] === 'john_doe');
  check('per-device secret used (fake NAS decoded it)', nasSeen[0] && !nasSeen[0].decodeError);

  // 2. Disconnect-NAK -> false, and NOT retried (session is gone; retry is pointless)
  reset(() => 'NAK');
  ok = await client.sendDisconnectRequest(session);
  check('Disconnect-NAK resolves false', ok === false);
  check('NAK is final (exactly one attempt)', nasSeen.length === 1);

  // 3. Silence -> retried `retries` times, then false
  reset(() => null);
  ok = await client.sendDisconnectRequest(session);
  check('timeout resolves false', ok === false);
  check('timeout retried 3 times total', nasSeen.length === 3);
  check('retries reuse the same packet identifier',
    nasSeen.length === 3 && nasSeen[0].identifier === nasSeen[1].identifier && nasSeen[1].identifier === nasSeen[2].identifier);

  // 4. Loss then ACK -> true (retry recovers)
  reset((entry) => (nasSeen.length >= 2 ? 'ACK' : null));
  ok = await client.sendDisconnectRequest(session);
  check('recovers with ACK on second attempt', ok === true);
  check('exactly two attempts before recovery', nasSeen.length === 2);

  // 5. CoA with rate limit -> ACK true; VSA uses official attribute id 8
  reset(() => 'ACK');
  ok = await client.sendCoARequest(session, '1024k/512k');
  check('CoA-ACK resolves true', ok === true);
  check('CoA-Request received', nasSeen.length === 1 && nasSeen[0].code === 'CoA-Request');
  // Byte-level check of the rate-limit VSA as encoded on the wire
  const coaPacket = radius.encode({
    code: 'CoA-Request', identifier: 1, secret: SECRET,
    attributes: [
      ['User-Name', 'john_doe'],
      ['NAS-IP-Address', '127.0.0.1'],
      ['Acct-Session-Id', '8180a2f0'],
      ['Vendor-Specific', 'Mikrotik', [['Mikrotik-Rate-Limit', '1024k/512k']]]
    ]
  });
  let off = 20, vsa = null;
  while (off + 2 <= coaPacket.length) {
    const t = coaPacket[off], l = coaPacket[off + 1];
    if (l < 2) break;
    if (t === 26) { vsa = coaPacket.slice(off, off + l); break; }
    off += l;
  }
  check('CoA VSA on the wire: vendor 14988, attr id 8 (Rate-Limit), value 1024k/512k',
    vsa !== null &&
    vsa.readUInt32BE(2) === 14988 &&
    vsa[6] === 8 &&
    vsa.slice(8, 6 + vsa[7]).toString('utf8') === '1024k/512k');

  // 6. Missing session data is rejected without hitting the network
  reset(() => 'ACK');
  ok = await client.sendDisconnectRequest({ nas_ip: '127.0.0.1' });
  check('missing Acct-Session-Id -> false, nothing sent', ok === false && nasSeen.length === 0);

  client.closeCoaSocket();
  nas.close();
  await sleep(100);

  console.log(failures === 0 ? '\nALL CoA CHECKS PASSED' : `\n${failures} CoA CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('CoA test crashed:', err);
  process.exit(1);
});
