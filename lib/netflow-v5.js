'use strict';

const HEADER_LENGTH = 24;
const RECORD_LENGTH = 48;
const MAX_RECORDS = 30;
const MAX_PACKET_LENGTH = HEADER_LENGTH + RECORD_LENGTH * MAX_RECORDS;

function ipv4At(buffer, offset) {
  return [buffer[offset], buffer[offset + 1], buffer[offset + 2], buffer[offset + 3]].join('.');
}

function parseNetflowV5(input) {
  if (!Buffer.isBuffer(input)) throw new TypeError('NetFlow datagram must be a Buffer');
  if (input.length < HEADER_LENGTH || input.length > MAX_PACKET_LENGTH) {
    throw new Error('Invalid NetFlow v5 datagram length');
  }

  const version = input.readUInt16BE(0);
  if (version !== 5) throw new Error('Unsupported NetFlow version: ' + version);

  const count = input.readUInt16BE(2);
  if (count < 1 || count > MAX_RECORDS) throw new Error('Invalid NetFlow v5 record count');
  if (input.length !== HEADER_LENGTH + count * RECORD_LENGTH) {
    throw new Error('NetFlow v5 record count does not match datagram length');
  }

  const systemUptimeMs = input.readUInt32BE(4);
  const unixSeconds = input.readUInt32BE(8);
  const unixNanoseconds = input.readUInt32BE(12);
  if (unixNanoseconds >= 1000000000) throw new Error('Invalid NetFlow export nanoseconds');

  const exportTimeMs = unixSeconds * 1000 + Math.floor(unixNanoseconds / 1000000);
  const header = {
    version, count, systemUptimeMs, unixSeconds, unixNanoseconds,
    sequence: input.readUInt32BE(16),
    engineType: input.readUInt8(20),
    engineId: input.readUInt8(21),
    samplingInterval: input.readUInt16BE(22) & 0x3fff
  };

  const flows = [];
  for (let index = 0; index < count; index++) {
    const offset = HEADER_LENGTH + index * RECORD_LENGTH;
    const firstUptimeMs = input.readUInt32BE(offset + 24);
    const lastUptimeMs = input.readUInt32BE(offset + 28);
    const firstAgeMs = (systemUptimeMs - firstUptimeMs) >>> 0;
    const lastAgeMs = (systemUptimeMs - lastUptimeMs) >>> 0;

    flows.push({
      recordIndex: index,
      srcAddress: ipv4At(input, offset),
      dstAddress: ipv4At(input, offset + 4),
      nextHop: ipv4At(input, offset + 8),
      inputInterface: input.readUInt16BE(offset + 12),
      outputInterface: input.readUInt16BE(offset + 14),
      packets: input.readUInt32BE(offset + 16),
      bytes: input.readUInt32BE(offset + 20),
      startedAt: new Date(exportTimeMs - firstAgeMs),
      endedAt: new Date(exportTimeMs - lastAgeMs),
      srcPort: input.readUInt16BE(offset + 32),
      dstPort: input.readUInt16BE(offset + 34),
      tcpFlags: input.readUInt8(offset + 37),
      protocol: input.readUInt8(offset + 38),
      tos: input.readUInt8(offset + 39),
      srcAs: input.readUInt16BE(offset + 40),
      dstAs: input.readUInt16BE(offset + 42),
      srcMask: input.readUInt8(offset + 44),
      dstMask: input.readUInt8(offset + 45)
    });
  }

  return { header, flows };
}

module.exports = { parseNetflowV5, HEADER_LENGTH, RECORD_LENGTH, MAX_RECORDS, MAX_PACKET_LENGTH };
