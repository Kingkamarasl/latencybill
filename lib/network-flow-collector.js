'use strict';

const dgram = require('dgram');
const crypto = require('crypto');
const { parseNetflowV5, MAX_PACKET_LENGTH: MAX_V5_PACKET_LENGTH } = require('./netflow-v5');
const { parseNetflowV9, parseIpfix, MAX_DATAGRAM_LENGTH } = require('./netflow-template');

function createNetworkFlowCollector({ pool, port = 2055, host = '0.0.0.0', logger = console } = {}) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('A PostgreSQL pool is required');
  const socket = dgram.createSocket('udp4');
  const templateCache = new Map();
  const stats = {
    enabled: true, listening: false, receivedDatagrams: 0, acceptedDatagrams: 0,
    malformedDatagrams: 0, unknownExporters: 0, receivedFlows: 0, storedFlows: 0,
    duplicateFlows: 0, queueDrops: 0, netflowV5Datagrams: 0, netflowV9Datagrams: 0,
    ipfixDatagrams: 0, templatesLearned: 0, lastReceivedAt: null, lastError: null
  };
  let inFlight = 0;
  const MAX_IN_FLIGHT_DATAGRAMS = 32;

  async function handleDatagram(message, remote) {
    stats.receivedDatagrams++;
    stats.lastReceivedAt = new Date().toISOString();
    if (message.length > MAX_DATAGRAM_LENGTH || message.length < 2) {
      stats.malformedDatagrams++;
      return;
    }

    let packet;
    try {
      const version = message.readUInt16BE(0);
      if (version === 5) {
        if (message.length > MAX_V5_PACKET_LENGTH) throw new Error('Invalid NetFlow v5 datagram length');
        packet = parseNetflowV5(message);
        stats.netflowV5Datagrams++;
      } else if (version === 9) {
        packet = parseNetflowV9(message, templateCache, Date.now(), remote.address);
        stats.netflowV9Datagrams++;
      } else if (version === 10) {
        packet = parseIpfix(message, templateCache, Date.now(), remote.address);
        stats.ipfixDatagrams++;
      } else {
        throw new Error('Unsupported flow protocol version: ' + version);
      }
      stats.templatesLearned += packet.templates ? packet.templates.length : 0;
    } catch (err) {
      stats.malformedDatagrams++;
      stats.lastError = err.message;
      return;
    }

    try {
      // NetFlow v5 has no message authentication. The exporter source IP must
      // match an active router, and the UDP port must also be firewall-allowlisted.
      const deviceResult = await pool.query(
        'SELECT id, tenant_id FROM mikrotik_devices WHERE is_active = true AND (ip_address = $1::inet OR wg_tunnel_ip = $1::inet) LIMIT 2',
        [remote.address]
      );

      if (deviceResult.rows.length !== 1 || !deviceResult.rows[0].tenant_id) {
        stats.unknownExporters++;
        return;
      }

      const device = deviceResult.rows[0];
      const exportTime = packet.header.exportTime != null ? new Date(packet.header.exportTime * 1000) :
        packet.header.unixSeconds != null ? new Date(packet.header.unixSeconds * 1000) : new Date();
      const flows = packet.flows.filter((flow) => flow.srcAddress && flow.dstAddress).map((flow) => ({
        ...flow,
        startedAt: flow.startedAt instanceof Date && !Number.isNaN(flow.startedAt.getTime()) ? flow.startedAt : exportTime,
        endedAt: flow.endedAt instanceof Date && !Number.isNaN(flow.endedAt.getTime()) ? flow.endedAt : exportTime
      }));
      if (!flows.length) return;
      const candidateIps = [...new Set(flows.flatMap((flow) => [flow.srcAddress, flow.dstAddress]))];
      const sessionResult = await pool.query(
        'SELECT framed_ip_address::text AS framed_ip, customer_id FROM sessions WHERE tenant_id = $1 AND device_id = $2 AND is_active = true AND framed_ip_address = ANY($3::inet[])',
        [device.tenant_id, device.id, candidateIps]
      );
      const sessionByIp = new Map(sessionResult.rows.map((row) => [row.framed_ip, row.customer_id]));

      const values = [];
      const rowsSql = flows.map((flow) => {
        const customerId = sessionByIp.get(flow.srcAddress) || sessionByIp.get(flow.dstAddress) || null;
        const fingerprint = crypto.createHash('sha256').update([
          device.id, remote.address, packet.header.observationDomainId || packet.header.sourceId || 0,
          packet.header.sequence, flow.recordIndex, flow.templateId || 0,
          flow.srcAddress, flow.dstAddress, flow.srcPort, flow.dstPort, flow.protocol,
          flow.startedAt.toISOString(), flow.endedAt.toISOString()
        ].join('|')).digest('hex');
        const row = [
          device.tenant_id, device.id, customerId, remote.address,
          flow.srcAddress, flow.dstAddress, flow.srcPort, flow.dstPort,
          flow.protocol, flow.tcpFlags, flow.tos, flow.inputInterface, flow.outputInterface,
          flow.packets, flow.bytes, flow.startedAt, flow.endedAt,
          packet.header.sequence, flow.recordIndex, fingerprint
        ];
        const start = values.length + 1;
        values.push(...row);
        return '(' + row.map((_, index) => '$' + (start + index)).join(', ') + ')';
      });

      stats.receivedFlows += flows.length;
      stats.acceptedDatagrams++;
      const sql = 'INSERT INTO network_flows (tenant_id, device_id, customer_id, exporter_ip, ' +
        'src_ip, dst_ip, src_port, dst_port, protocol, tcp_flags, tos, input_interface, output_interface, ' +
        'packets, bytes, flow_started_at, flow_ended_at, export_sequence, record_index, fingerprint) VALUES ' +
        rowsSql.join(', ') + ' ON CONFLICT (device_id, fingerprint) DO NOTHING';
      const insert = await pool.query(sql, values);
      stats.storedFlows += insert.rowCount || 0;
      stats.duplicateFlows += flows.length - (insert.rowCount || 0);
    } catch (err) {
      stats.lastError = err.message;
      logger.error('[NETFLOW] Failed to process datagram:', err.message);
    }
  }

  socket.on('message', (message, remote) => {
    if (inFlight >= MAX_IN_FLIGHT_DATAGRAMS) {
      stats.queueDrops++;
      return;
    }
    inFlight++;
    handleDatagram(message, remote).catch((err) => {
      stats.lastError = err.message;
      logger.error('[NETFLOW] Unexpected collector error:', err.message);
    }).finally(() => { inFlight--; });
  });
  socket.on('error', (err) => {
    stats.lastError = err.message;
    logger.error('[NETFLOW] UDP socket error:', err.message);
  });
  socket.on('close', () => { stats.listening = false; });

  return {
    stats,
    processDatagram: handleDatagram,
    async start() {
      if (stats.listening) return;
      await new Promise((resolve, reject) => {
        const onError = (err) => { socket.removeListener('listening', onListening); reject(err); };
        const onListening = () => { socket.removeListener('error', onError); resolve(); };
        socket.once('error', onError);
        socket.once('listening', onListening);
        socket.bind(port, host);
      });
      stats.listening = true;
      logger.log('[NETFLOW] NetFlow v5/v9/IPFIX collector listening on ' + host + ':' + port + '/udp');
    },
    async close() {
      if (!stats.listening) return;
      await new Promise((resolve) => socket.close(resolve));
      stats.listening = false;
    }
  };
}

module.exports = { createNetworkFlowCollector };
