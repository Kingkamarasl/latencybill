'use strict';

const { parseNetflowV5 } = require('../lib/netflow-v5');
const { createNetworkFlowCollector } = require('../lib/network-flow-collector');

let failures = 0;
function check(name, condition) {
  console.log((condition ? 'PASS' : 'FAIL') + '  ' + name);
  if (!condition) failures++;
}

function samplePacket() {
  const packet = Buffer.alloc(24 + 48);
  packet.writeUInt16BE(5, 0);
  packet.writeUInt16BE(1, 2);
  packet.writeUInt32BE(5000000, 4);
  packet.writeUInt32BE(1765000000, 8);
  packet.writeUInt32BE(500000000, 12);
  packet.writeUInt32BE(7, 16);
  packet.writeUInt8(1, 20);
  packet.writeUInt8(2, 21);

  const o = 24;
  packet.set([10, 0, 0, 10], o);
  packet.set([8, 8, 8, 8], o + 4);
  packet.set([0, 0, 0, 0], o + 8);
  packet.writeUInt16BE(1, o + 12);
  packet.writeUInt16BE(2, o + 14);
  packet.writeUInt32BE(3, o + 16);
  packet.writeUInt32BE(1500, o + 20);
  packet.writeUInt32BE(4990000, o + 24);
  packet.writeUInt32BE(4999000, o + 28);
  packet.writeUInt16BE(12345, o + 32);
  packet.writeUInt16BE(443, o + 34);
  packet.writeUInt8(0x18, o + 37);
  packet.writeUInt8(6, o + 38);
  packet.writeUInt8(0, o + 39);
  packet.writeUInt8(24, o + 44);
  packet.writeUInt8(0, o + 45);
  return packet;
}

(async () => {
  const packet = samplePacket();
  const parsed = parseNetflowV5(packet);
  check('parses NetFlow v5 header and sequence', parsed.header.version === 5 && parsed.header.sequence === 7);
  check('parses IPv4 tuple, ports and protocol', parsed.flows[0].srcAddress === '10.0.0.10' &&
    parsed.flows[0].dstAddress === '8.8.8.8' && parsed.flows[0].srcPort === 12345 &&
    parsed.flows[0].dstPort === 443 && parsed.flows[0].protocol === 6);
  check('parses packet and byte counters', parsed.flows[0].packets === 3 && parsed.flows[0].bytes === 1500);
  check('converts exporter uptime timestamps to dates', parsed.flows[0].startedAt instanceof Date &&
    parsed.flows[0].endedAt instanceof Date && parsed.flows[0].startedAt < parsed.flows[0].endedAt);

  let badVersion = Buffer.from(packet);
  badVersion.writeUInt16BE(9, 0);
  let rejectedVersion = false;
  try { parseNetflowV5(badVersion); } catch (_) { rejectedVersion = true; }
  check('rejects unsupported NetFlow v9 instead of mis-decoding it', rejectedVersion);

  let badLength = Buffer.from(packet.subarray(0, packet.length - 1));
  let rejectedLength = false;
  try { parseNetflowV5(badLength); } catch (_) { rejectedLength = true; }
  check('rejects truncated datagrams', rejectedLength);

  const calls = [];
  let insertRowCount = 1;
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('FROM mikrotik_devices')) {
        return { rows: [{ id: 'device-1', tenant_id: 'tenant-1' }] };
      }
      if (sql.includes('FROM sessions')) {
        return { rows: [{ framed_ip: '10.0.0.10', customer_id: 'customer-1' }] };
      }
      if (sql.includes('INSERT INTO network_flows')) return { rowCount: insertRowCount, rows: [] };
      throw new Error('Unexpected SQL in test');
    }
  };
  const logger = { log() {}, error() {} };
  const collector = createNetworkFlowCollector({ pool, logger });

  await collector.processDatagram(packet, { address: '198.51.100.9' });
  const insertCall = calls.find((call) => call.sql.includes('INSERT INTO network_flows'));
  check('accepts a registered exporter and writes the flow', !!insertCall && collector.stats.storedFlows === 1);
  check('attributes flow to active tenant customer IP', !!insertCall && insertCall.params[2] === 'customer-1');
  check('stores tenant and router identifiers from database mapping', !!insertCall &&
    insertCall.params[0] === 'tenant-1' && insertCall.params[1] === 'device-1');
  check('deduplicates repeated datagrams through stable fingerprint', !!insertCall &&
    insertCall.sql.includes('ON CONFLICT (device_id, fingerprint) DO NOTHING'));

  insertRowCount = 0;
  await collector.processDatagram(packet, { address: '198.51.100.9' });
  check('counts duplicate flow exports without storing them twice', collector.stats.duplicateFlows === 1);

  let unknownCalls = 0;
  const unknownCollector = createNetworkFlowCollector({
    logger,
    pool: { async query() { unknownCalls++; return { rows: [] }; } }
  });
  await unknownCollector.processDatagram(packet, { address: '203.0.113.77' });
  check('rejects exporters not mapped to an active tenant router', unknownCollector.stats.unknownExporters === 1);

  let malformedCalls = 0;
  const malformedCollector = createNetworkFlowCollector({
    logger,
    pool: { async query() { malformedCalls++; return { rows: [] }; } }
  });
  await malformedCollector.processDatagram(Buffer.from([0, 5, 0]), { address: '198.51.100.9' });
  check('drops malformed UDP packets before database access',
    malformedCollector.stats.malformedDatagrams === 1 && malformedCalls === 0);

  if (failures) {
    console.error(failures + ' NETFLOW CHECK(S) FAILED');
    process.exit(1);
  }
  console.log('ALL NETFLOW CHECKS PASSED');
})().catch((err) => {
  console.error('NetFlow test crashed:', err);
  process.exit(1);
});
