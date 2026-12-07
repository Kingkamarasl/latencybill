const net = require('net');

function normalizeIp(value) {
  let ip = String(value || '').trim();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (ip.toLowerCase().startsWith('::ffff:')) ip = ip.slice(7);
  return net.isIP(ip) ? ip : null;
}

function normalizeDomain(value) {
  const domain = String(value || '').trim().toLowerCase().replace(/\.$/, '');
  if (!domain || domain.length > 253 || domain.startsWith('.') || domain.endsWith('.')) return null;
  const labels = domain.split('.');
  if (labels.some((label) => !label || label.length > 63 || !/^[a-z0-9_-]+$/.test(label))) return null;
  return domain;
}

function parseMikroTikDnsLog(message) {
  const raw = String(message || '').trim();
  if (!raw || raw.length > 8192) return null;
  const match = /dns query from (\[[0-9a-fA-F:]+\]|(?:\d{1,3}\.){3}\d{1,3}|[0-9a-fA-F:]+):\s*#(\d+)\s+([^\s]+)\s+([A-Za-z0-9-]{1,16})/i.exec(raw);
  if (!match) return null;
  const clientIp = normalizeIp(match[1]);
  const domain = normalizeDomain(match[3]);
  const queryType = match[4].toUpperCase();
  if (!clientIp || !domain || !/^[A-Z0-9-]{1,16}$/.test(queryType)) return null;
  return { clientIp, queryId: match[2], domain, queryType };
}

function normalizeSyslogSource(value) {
  return normalizeIp(value);
}

module.exports = { parseMikroTikDnsLog, normalizeIp, normalizeDomain, normalizeSyslogSource };
