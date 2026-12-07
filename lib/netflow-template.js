'use strict';

// RFC 3954 (NetFlow v9) and RFC 7011 (IPFIX) template-based decoder.
// Templates are kept in-process and must be re-learned after collector restart.
const MAX_DATAGRAM_LENGTH = 65535;
const MAX_FIELDS = 128;
const MAX_RECORDS_PER_SET = 4096;
const TEMPLATE_TTL_MS = 60 * 60 * 1000;
const MAX_CACHED_TEMPLATES = 4096;

function readUnsigned(buffer, offset, length) {
  if (length === 1) return buffer.readUInt8(offset);
  if (length === 2) return buffer.readUInt16BE(offset);
  if (length === 4) return buffer.readUInt32BE(offset);
  if (length === 8) return buffer.readBigUInt64BE(offset).toString();
  return null;
}

function normalizeAddress(buffer, offset, length) {
  if (length === 4) return [...buffer.subarray(offset, offset + 4)].join('.');
  if (length !== 16) return null;
  const parts = [];
  for (let i = 0; i < 16; i += 2) parts.push(buffer.readUInt16BE(offset + i).toString(16));
  // RFC 5952 zero compression (longest run, first on ties).
  let bestStart = -1, bestLength = 1;
  for (let i = 0; i < 8;) {
    if (parts[i] !== '0') { i++; continue; }
    let j = i;
    while (j < 8 && parts[j] === '0') j++;
    if (j - i > bestLength) { bestStart = i; bestLength = j - i; }
    i = j;
  }
  if (bestStart < 0) return parts.join(':');
  const left = parts.slice(0, bestStart).join(':');
  const right = parts.slice(bestStart + bestLength).join(':');
  return left + '::' + right;
}

function decodeField(buffer, offset, field) {
  const id = field.id;
  if (id === 8 || id === 12) return normalizeAddress(buffer, offset, field.length);
  if (id === 27 || id === 28) return normalizeAddress(buffer, offset, field.length);
  return readUnsigned(buffer, offset, field.length);
}

function decodeRecord(buffer, offset, template) {
  const out = {};
  let cursor = offset;
  for (const field of template.fields) {
    if (field.length === 65535 || cursor + field.length > buffer.length) return null;
    const value = decodeField(buffer, cursor, field);
    if (field.enterprise === 0) out[field.id] = value;
    cursor += field.length;
  }

  const source = out[8] || out[27] || null;
  const destination = out[12] || out[28] || null;
  const startMs = out[152] != null ? Number(out[152]) :
    out[150] != null ? Number(out[150]) * 1000 : null;
  const endMs = out[153] != null ? Number(out[153]) :
    out[151] != null ? Number(out[151]) * 1000 : null;

  return {
    srcAddress: source,
    dstAddress: destination,
    srcPort: out[7] ?? 0,
    dstPort: out[11] ?? 0,
    protocol: out[4] ?? 0,
    tos: out[5] ?? 0,
    tcpFlags: out[6] ?? 0,
    inputInterface: out[10] ?? null,
    outputInterface: out[14] ?? null,
    packets: out[2] ?? 0,
    bytes: out[1] ?? 0,
    startedAt: startMs != null ? new Date(startMs) : null,
    endedAt: endMs != null ? new Date(endMs) : null,
    rawFields: out
  };
}

function parseTemplateSet(buffer, offset, end, version, cache, now, namespace) {
  const templates = [];
  let cursor = offset;
  while (cursor + 4 <= end) {
    const templateId = buffer.readUInt16BE(cursor);
    const fieldCount = buffer.readUInt16BE(cursor + 2);
    cursor += 4;
    if (templateId === 0 || fieldCount === 0 || fieldCount > MAX_FIELDS) {
      throw new Error('Invalid flow template header');
    }
    const fields = [];
    for (let i = 0; i < fieldCount; i++) {
      if (cursor + 4 > end) throw new Error('Truncated flow template');
      let id = buffer.readUInt16BE(cursor);
      const length = buffer.readUInt16BE(cursor + 2);
      cursor += 4;
      let enterprise = 0;
      if (version === 10 && (id & 0x8000)) {
        id &= 0x7fff;
        if (cursor + 4 > end) throw new Error('Truncated IPFIX enterprise field');
        enterprise = buffer.readUInt32BE(cursor);
        cursor += 4;
      }
      if (length === 0) throw new Error('Invalid zero-length template field');
      fields.push({ id, length, enterprise });
    }
    const template = { fields, recordLength: fields.reduce((n, f) => n + f.length, 0), updatedAt: now };
    for (const [key, value] of cache) {
      if (now - value.updatedAt > TEMPLATE_TTL_MS) cache.delete(key);
    }
    if (!cache.has((namespace ? namespace + ':' : '') + version + ':' + templateId) && cache.size >= MAX_CACHED_TEMPLATES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set((namespace ? namespace + ':' : '') + version + ':' + templateId, template);
    templates.push({ templateId, fieldCount, enterpriseFields: fields.filter(f => f.enterprise).length });
  }
  // A trailing 1-3 zero bytes are set padding; non-zero trailing bytes are malformed.
  for (; cursor < end; cursor++) if (buffer[cursor] !== 0) throw new Error('Invalid template-set padding');
  return templates;
}

function parseTemplateBased(input, cache, expectedVersion, now = Date.now(), namespace = '') {
  if (!Buffer.isBuffer(input)) throw new TypeError('Flow datagram must be a Buffer');
  if (input.length < (expectedVersion === 9 ? 20 : 16) || input.length > MAX_DATAGRAM_LENGTH) {
    throw new Error('Invalid flow datagram length');
  }
  const version = input.readUInt16BE(0);
  if (version !== expectedVersion) throw new Error('Unexpected flow protocol version');
  const headerLength = version === 9 ? 20 : 16;
  const declaredLength = version === 10 ? input.readUInt16BE(2) : input.length;
  if (declaredLength !== input.length || declaredLength < headerLength) {
    throw new Error('Invalid flow datagram declared length');
  }

  const header = version === 9 ? {
    version, count: input.readUInt16BE(2), systemUptimeMs: input.readUInt32BE(4),
    unixSeconds: input.readUInt32BE(8), sequence: input.readUInt32BE(12),
    sourceId: input.readUInt32BE(16)
  } : {
    version, length: declaredLength, exportTime: input.readUInt32BE(4),
    sequence: input.readUInt32BE(8), observationDomainId: input.readUInt32BE(12)
  };

  const flows = [], templates = [];
  const templateNamespace = namespace ? namespace + ':' + (version === 9 ? header.sourceId : header.observationDomainId) : '';
  let cursor = headerLength;
  while (cursor < declaredLength) {
    if (cursor + 4 > declaredLength) throw new Error('Truncated flow set header');
    const setId = input.readUInt16BE(cursor);
    const setLength = input.readUInt16BE(cursor + 2);
    if (setLength < 4 || cursor + setLength > declaredLength) throw new Error('Invalid flow set length');
    const setStart = cursor + 4, setEnd = cursor + setLength;
    if ((version === 9 && setId === 0) || (version === 10 && setId === 2)) {
      templates.push(...parseTemplateSet(input, setStart, setEnd, version, cache, now, templateNamespace));
    } else if ((version === 9 && setId >= 256) || (version === 10 && setId >= 256)) {
      const template = cache.get((templateNamespace ? templateNamespace + ':' : '') + version + ':' + setId);
      if (template && now - template.updatedAt <= TEMPLATE_TTL_MS && template.recordLength > 0) {
        let recordOffset = setStart, records = 0;
        while (recordOffset + template.recordLength <= setEnd && records < MAX_RECORDS_PER_SET) {
          const record = decodeRecord(input, recordOffset, template);
          if (!record) break;
          flows.push({ ...record, recordIndex: records, templateId: setId });
          recordOffset += template.recordLength;
          records++;
        }
        // Remaining bytes may be up to three bytes of zero padding.
        for (; recordOffset < setEnd; recordOffset++) {
          if (input[recordOffset] !== 0) throw new Error('Invalid data-set padding or record length');
        }
      }
    }
    cursor += setLength;
  }
  return { header, flows, templates };
}

function parseNetflowV9(input, cache, now, namespace) {
  return parseTemplateBased(input, cache, 9, now, namespace);
}
function parseIpfix(input, cache, now, namespace) {
  return parseTemplateBased(input, cache, 10, now, namespace);
}

module.exports = { parseNetflowV9, parseIpfix, MAX_DATAGRAM_LENGTH, TEMPLATE_TTL_MS, MAX_CACHED_TEMPLATES };
