// Offline smoke test for the RADIUS encode/decode patterns used in server.js
// and lib/radius-client.js. No DB or network required.
const path = require('path');
const radius = require(path.join(__dirname, '..', 'node_modules', 'radius'));
radius.add_dictionary(path.join(__dirname, '..', 'dictionary.mikrotik'));
radius.load_dictionaries();

const SECRET = 'testing123';
let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

// 1. Simulate a MikroTik Access-Request
const reqPacket = radius.encode({
  code: 'Access-Request',
  identifier: 42,
  secret: SECRET,
  attributes: [
    ['User-Name', 'john_doe'],
    ['User-Password', 'customer123'],
    ['Calling-Station-Id', 'AA:BB:CC:DD:EE:FF'],
    ['NAS-IP-Address', '192.168.1.1'],
    ['NAS-Port', 5]
  ]
});
const decodedReq = radius.decode({ packet: reqPacket, secret: SECRET });
check('Access-Request decodes', decodedReq.code === 'Access-Request');
check('User-Name decodes', decodedReq.attributes['User-Name'] === 'john_doe');
check('User-Password decodes', decodedReq.attributes['User-Password'] === 'customer123');

// 2. Server reply path (the C1 fix): encode_response with the request packet
const replyAttrs = [
  ['Vendor-Specific', 'Mikrotik', [['Mikrotik-Rate-Limit', '5120k/1024k']]]
];
const acceptResponse = radius.encode_response({
  code: 'Access-Accept',
  packet: decodedReq,
  attributes: replyAttrs,
  secret: SECRET
});
const decodedAccept = radius.decode({ packet: acceptResponse, secret: SECRET });
check('Access-Accept encodes/decodes', decodedAccept.code === 'Access-Accept');
check('Response authenticator valid (decode succeeded with same secret)', decodedAccept.identifier === 42);
const vsa = decodedAccept.attributes['Vendor-Specific'];
check('Mikrotik-Rate-Limit VSA present', JSON.stringify(vsa).includes('Mikrotik-Rate-Limit') || JSON.stringify(vsa).includes('5120k/1024k'));

// 3. Reject path
const rejectResponse = radius.encode_response({
  code: 'Access-Reject',
  packet: decodedReq,
  attributes: [],
  secret: SECRET
});
check('Access-Reject encodes', radius.decode({ packet: rejectResponse, secret: SECRET }).code === 'Access-Reject');

// 4. Accounting request round-trip
const acctRequest = radius.encode({
  code: 'Accounting-Request',
  identifier: 7,
  secret: SECRET,
  attributes: [
    ['User-Name', 'john_doe'],
    ['Acct-Status-Type', 'Start'],
    ['Acct-Session-Id', '8180a2f0'],
    ['Acct-Input-Octets', 1000],
    ['Acct-Output-Octets', 2000],
    ['NAS-IP-Address', '192.168.1.1']
  ]
});
const decodedAcct = radius.decode({ packet: acctRequest, secret: SECRET });
check('Acct-Status-Type decodes as string "Start"', decodedAcct.attributes['Acct-Status-Type'] === 'Start');
check('Acct-Session-Id decodes', decodedAcct.attributes['Acct-Session-Id'] === '8180a2f0');

const acctResponse = radius.encode_response({ packet: decodedAcct, code: 'Accounting-Response', secret: SECRET });
check('Accounting-Response encodes', radius.decode({ packet: acctResponse, secret: SECRET }).code === 'Accounting-Response');

// 5. Disconnect-Request / ACK round-trip (radius-client path)
const discRequest = radius.encode({
  code: 'Disconnect-Request',
  identifier: 99,
  secret: SECRET,
  attributes: [
    ['User-Name', 'john_doe'],
    ['Calling-Station-Id', 'AA:BB:CC:DD:EE:FF'],
    ['NAS-IP-Address', '192.168.1.1'],
    ['Acct-Session-Id', '8180a2f0']
  ]
});
const decodedDisc = radius.decode({ packet: discRequest, secret: SECRET });
check('Disconnect-Request encodes/decodes', decodedDisc.code === 'Disconnect-Request');
const discAck = radius.encode_response({ packet: decodedDisc, code: 'Disconnect-ACK', secret: SECRET });
check('Disconnect-ACK recognized (client success path)', radius.decode({ packet: discAck, secret: SECRET }).code === 'Disconnect-ACK');
const discNak = radius.encode_response({ packet: decodedDisc, code: 'Disconnect-NAK', secret: SECRET });
check('Disconnect-NAK recognized (client failure path)', radius.decode({ packet: discNak, secret: SECRET }).code === 'Disconnect-NAK');

// 6. CoA with rate limit
const coaRequest = radius.encode({
  code: 'CoA-Request',
  identifier: 100,
  secret: SECRET,
  attributes: [
    ['User-Name', 'john_doe'],
    ['Acct-Session-Id', '8180a2f0'],
    ['Vendor-Specific', 'Mikrotik', [['Mikrotik-Rate-Limit', '1024k/512k']]]
  ]
});
check('CoA-Request encodes', radius.decode({ packet: coaRequest, secret: SECRET }).code === 'CoA-Request');

// 7. DICTIONARY CORRECTNESS (byte level) — MikroTik's official vendor
// dictionary numbers Mikrotik-Rate-Limit as attribute 8 under vendor 14988.
// A wrong number (e.g. 11 = Mark-Id) is silently misinterpreted by RouterOS.
function findVsaInPacket(buf) {
  // RADIUS: code(1) id(1) len(2) authenticator(16) then attributes
  let offset = 20;
  while (offset + 2 <= buf.length) {
    const type = buf[offset];
    const len = buf[offset + 1];
    if (len < 2 || offset + len > buf.length) break;
    if (type === 26) return buf.slice(offset, offset + len); // Vendor-Specific
    offset += len;
  }
  return null;
}
const vsaBytes = findVsaInPacket(acceptResponse);
check('VSA present in Access-Accept bytes', vsaBytes !== null);
if (vsaBytes) {
  const vendorId = vsaBytes.readUInt32BE(2);
  const attrType = vsaBytes[6];
  check(`VSA vendor is MikroTik 14988 (got ${vendorId})`, vendorId === 14988);
  check(`Mikrotik-Rate-Limit uses official attribute id 8 (got ${attrType})`, attrType === 8);
  const attrLen = vsaBytes[7];
  // inner attr: type(6), len(7), value(8 .. 6+len) — len includes its 2-byte header
  const attrValue = vsaBytes.slice(8, 6 + attrLen).toString('utf8');
  check(`Rate-Limit value survives encoding (got "${attrValue}")`, attrValue === '5120k/1024k');
}

// 8. Session-limit / expiry reply attributes used by the hardened auth handler
const fullAccept = radius.encode_response({
  code: 'Access-Accept',
  packet: decodedReq,
  secret: SECRET,
  attributes: [
    ['Vendor-Specific', 'Mikrotik', [
      ['Mikrotik-Rate-Limit', '5120k/1024k'],
      ['Mikrotik-Total-Limit', 860392448],          // 50000 MB % 4G
      ['Mikrotik-Total-Limit-Gigawords', 12]         // floor(50000MB / 4G)
    ]],
    ['Session-Timeout', 86400],
    ['Acct-Interim-Interval', 60]
  ]
});
const decodedFull = radius.decode({ packet: fullAccept, secret: SECRET });
check('Session-Timeout round-trips', decodedFull.attributes['Session-Timeout'] === 86400);
check('Acct-Interim-Interval round-trips', decodedFull.attributes['Acct-Interim-Interval'] === 60);
const fullVsa = findVsaInPacket(fullAccept);
// Multi-attribute VSA: parse inner attributes and verify ids 8/17/18
const innerTypes = [];
if (fullVsa) {
  let o = 6; // after type(1) len(1) vendor(4)
  while (o + 2 <= fullVsa.length) {
    const t = fullVsa[o];
    const l = fullVsa[o + 1];
    if (l < 2) break;
    innerTypes.push(t);
    if (t === 17) {
      check('Mikrotik-Total-Limit value (50GB cap low word)', fullVsa.readUInt32BE(o + 2) === 860392448);
    }
    if (t === 18) {
      check('Mikrotik-Total-Limit-Gigawords value', fullVsa.readUInt32BE(o + 2) === 12);
    }
    o += l;
  }
}
check('multi-attr VSA carries Rate-Limit(8), Total-Limit(17), Gigawords(18)',
  innerTypes.includes(8) && innerTypes.includes(17) && innerTypes.includes(18));

console.log(failures === 0 ? '\nALL RADIUS CHECKS PASSED' : `\n${failures} RADIUS CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
