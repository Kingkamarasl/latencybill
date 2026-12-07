/**
 * RouterOS Operations Service (Feature 2 — NAS detail page)
 * ----------------------------------------------------------
 * High-level router operations built on the repaired MikroTikAPI client
 * (pooled connections, retries, multi-record prints). Everything the UI can
 * do to a router goes through the whitelists in this file — arbitrary
 * commands are never accepted from HTTP.
 *
 * Groups:
 *   - connection resolution (tunnel IP for adopted routers, decrypted creds)
 *   - discovery: neighbors, CAPsMAN, bridge hosts, leases, ARP, wireless,
 *     hotspot/ppp active
 *   - actions: reboot, rename, upgrade check/install, port set, PoE status,
 *     CAPsMAN config, kick client
 *   - guided config sections: whitelisted list/add/set/remove
 *   - config snapshots: /export to file -> read contents -> store; restore
 *     via file write + /import; line diff
 *
 * All functions throw Errors with .code for the API layer to map to HTTP:
 *   api_not_configured | api_unreachable | router_error | bad_request
 */

const MikroTikAPI = require('./mikrotik-api');
const { decryptSecret } = require('./crypto-service');

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

function routerTarget(device) {
  if (!device.api_enabled || !device.api_username || !device.api_password) {
    throw Object.assign(new Error('RouterOS API is not configured for this device'), { code: 'api_not_configured' });
  }
  const host = device.wg_enabled && device.wg_tunnel_ip
    ? String(device.wg_tunnel_ip).split('/')[0]
    : String(device.ip_address);
  let password;
  try {
    password = decryptSecret(device.api_password);
  } catch (_) {
    throw Object.assign(new Error('Stored API password cannot be decrypted (CREDS_ENC_KEY mismatch?)'), { code: 'api_not_configured' });
  }
  return { host, port: device.api_port || 8728, user: device.api_username, password, timeout: 8000 };
}

function withRouter(device, fn) {
  return MikroTikAPI.withConnection(routerTarget(device), fn);
}

/** Normalize a print result to an array of records; trap => coded error. */
function recordsOf(result, what) {
  if (result.type === 'trap') {
    throw Object.assign(new Error(`${what}: ${result.attributes.message || 'router rejected the command'}`), { code: 'router_error' });
  }
  return result.records || [];
}

// ---------------------------------------------------------------------------
// Discovery (each source fails independently — partial results are fine)
// ---------------------------------------------------------------------------

async function safeRecords(api, cmdWords, what) {
  try {
    const r = await api.cmd(cmdWords);
    if (r.type === 'trap') return { ok: false, error: r.attributes.message || what, records: [] };
    return { ok: true, records: r.records || [] };
  } catch (err) {
    return { ok: false, error: err.message, records: [] };
  }
}

async function discover(device) {
  return withRouter(device, async (api) => {
    const [neighbors, capsman, bridgeHosts, leases, arp, wireless, hotspotActive, pppActive, identity, resource] = await Promise.all([
      safeRecords(api, ['/ip/neighbor/print'], 'neighbors'),
      safeRecords(api, ['/caps-man/registration-table/print'], 'capsman'),
      safeRecords(api, ['/interface/bridge/host/print'], 'bridge-hosts'),
      safeRecords(api, ['/ip/dhcp-server/lease/print'], 'dhcp-leases'),
      safeRecords(api, ['/ip/arp/print'], 'arp'),
      // v7 'wifi' package; older 'wireless' falls back below
      safeRecords(api, ['/interface/wifi/registration-table/print'], 'wireless'),
      safeRecords(api, ['/ip/hotspot/active/print'], 'hotspot-active'),
      safeRecords(api, ['/ppp/active/print'], 'ppp-active'),
      safeRecords(api, ['/system/identity/print'], 'identity'),
      safeRecords(api, ['/system/resource/print'], 'resource')
    ]);

    let wirelessOut = wireless;
    if (!wireless.ok) {
      wirelessOut = await safeRecords(api, ['/interface/wireless/registration-table/print'], 'wireless-legacy');
    }

    return {
      identity: identity.ok ? (identity.records[0] || null) : null,
      resource: resource.ok ? (resource.records[0] || null) : null,
      neighbors,
      capsman,
      bridgeHosts,
      leases,
      arp,
      wireless: wirelessOut,
      hotspotActive,
      pppActive
    };
  });
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function compareRouterOSVersions(installed, latest) {
  if (!installed || !latest) return null;
  const parse = (value) => {
    const match = String(value).trim().match(/^(\d+(?:\.\d+){1,3})/);
    return match ? match[1].split('.').map((part) => Number(part)) : null;
  };
  const a = parse(installed), b = parse(latest);
  if (!a || !b) return null;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] || 0, bv = b[i] || 0;
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return 0;
}

const ACTION_WHITELIST = new Set([
  'reboot', 'rename', 'checkUpgrade', 'systemHealth', 'installUpgrade',
  'portSet', 'poeStatus', 'capsmanConfigSet', 'kickClient'
]);

async function runAction(device, action, params = {}) {
  if (!ACTION_WHITELIST.has(action)) {
    throw Object.assign(new Error(`Unknown action '${action}'`), { code: 'bad_request' });
  }

  return withRouter(device, async (api) => {
    switch (action) {
      case 'reboot': {
        if (params.confirm !== true) {
          throw Object.assign(new Error('reboot requires confirm=true'), { code: 'bad_request' });
        }
        const r = await api.cmd(['/system/reboot']);
        return { sent: true, note: 'Router is rebooting; expect ~1-3 min downtime', raw: r.attributes };
      }

      case 'rename': {
        const name = String(params.name || '').trim();
        if (!name || !/^[A-Za-z0-9 _.-]{1,64}$/.test(name)) {
          throw Object.assign(new Error('Invalid router name'), { code: 'bad_request' });
        }
        const r = await api.cmd(['/system/identity/set', `=name=${name}`]);
        if (r.type === 'trap') throw Object.assign(new Error(r.attributes.message || 'rename failed'), { code: 'router_error' });
        return { ok: true, name };
      }

      case 'checkUpgrade': {
        // Read-only inventory: check the update service, then read the current
        // update channel/package state and installed RouterOS resource version.
        const check = await api.cmd(['/system/package/update/check-for-updates']);
        const [updateState, resource, routerboard] = await Promise.all([
          safeRecords(api, ['/system/package/update/print'], 'package-update-state'),
          safeRecords(api, ['/system/resource/print'], 'system-resource'),
          safeRecords(api, ['/system/routerboard/print'], 'routerboard-firmware')
        ]);
        const state = updateState.records[0] || {};
        const system = resource.records[0] || {};
        const board = routerboard.records[0] || {};
        const installedVersion = check.attributes['installed-version'] ||
          state['installed-version'] || system.version || null;
        const latestVersion = check.attributes['latest-version'] ||
          state['latest-version'] || null;
        const channel = state.channel || check.attributes.channel || null;
        const status = check.attributes.status || state.status ||
          (check.type === 'trap' ? 'unknown' : 'checked');
        const comparable = compareRouterOSVersions(installedVersion, latestVersion);
        const routerboardComparable = compareRouterOSVersions(board['current-firmware'], board['upgrade-firmware']);
        return {
          status,
          installedVersion,
          latestVersion,
          channel,
          architecture: system['architecture-name'] || null,
          boardName: board.model || system['board-name'] || null,
          routerboardCurrentFirmware: board['current-firmware'] || null,
          routerboardUpgradeFirmware: board['upgrade-firmware'] || null,
          routerboardFirmwareUpdateAvailable: routerboardComparable === null ? null : routerboardComparable < 0,
          updateAvailable: comparable === null ? null : comparable < 0,
          message: check.attributes.message || state.message || null,
          checkedAt: new Date().toISOString(),
          partial: !updateState.ok || !resource.ok,
          errors: [updateState, resource].filter((item) => !item.ok).map((item) => item.error)
        };
      }

      case 'systemHealth': {
        // Read-only live diagnostics. RouterOS versions and board models expose
        // different health fields, so unsupported sources are reported as partial.
        const [resource, boardHealth, clock, identity] = await Promise.all([
          safeRecords(api, ['/system/resource/print'], 'system-resource'),
          safeRecords(api, ['/system/health/print'], 'board-health'),
          safeRecords(api, ['/system/clock/print'], 'system-clock'),
          safeRecords(api, ['/system/identity/print'], 'system-identity')
        ]);
        const errors = [resource, boardHealth, clock, identity]
          .filter((item) => !item.ok)
          .map((item) => item.error);
        return {
          resource: resource.records[0] || null,
          boardHealth: boardHealth.records[0] || null,
          clock: clock.records[0] || null,
          identity: identity.records[0] || null,
          partial: errors.length > 0,
          errors
        };
      }

      case 'installUpgrade': {
        if (params.confirm !== true) {
          throw Object.assign(new Error('installUpgrade requires confirm=true (the router WILL reboot)'), { code: 'bad_request' });
        }
        await api.cmd(['/system/package/update/install']);
        return { sent: true, note: 'Upgrade started; router will reboot. Firmware does NOT auto-revert — snapshot taken by caller beforehand.' };
      }

      case 'portSet': {
        const port = String(params.port || '');
        if (!port) throw Object.assign(new Error('port (interface name) required'), { code: 'bad_request' });
        if (typeof params.disabled !== 'boolean') {
          throw Object.assign(new Error('disabled (boolean) required'), { code: 'bad_request' });
        }
        const find = await api.cmd(['/interface/ethernet/print', '?name=' + port, '=.proplist=.id,name']);
        const rec = (find.records || [])[0];
        if (!rec) throw Object.assign(new Error(`Ethernet port '${port}' not found`), { code: 'bad_request' });
        const r = await api.cmd(['/interface/ethernet/set', `=.id=${rec['.id']}`, `=disabled=${params.disabled ? 'yes' : 'no'}`]);
        if (r.type === 'trap') throw Object.assign(new Error(r.attributes.message || 'portSet failed'), { code: 'router_error' });
        return { ok: true, port, disabled: params.disabled };
      }

      case 'poeStatus': {
        const port = String(params.port || '');
        if (port) {
          const find = await api.cmd(['/interface/ethernet/print', '?name=' + port, '=.proplist=.id']);
          const rec = (find.records || [])[0];
          if (!rec) throw Object.assign(new Error(`Ethernet port '${port}' not found`), { code: 'bad_request' });
          const mon = await api.cmd(['/interface/ethernet/poe/monitor', `=.id=${rec['.id']}`, '=once=']);
          return { port, poe: mon.attributes || {} };
        }
        const all = await api.cmd(['/interface/ethernet/poe/print']);
        return { poe: recordsOf(all, 'poe') };
      }

      case 'capsmanConfigSet': {
        const id = String(params.id || '');
        if (!id) throw Object.assign(new Error('CAPsMAN configuration .id required'), { code: 'bad_request' });
        const words = ['/caps-man/configuration/set', `=.id=${id}`];
        if (params.ssid !== undefined) words.push(`=ssid=${sanitizeValue(params.ssid)}`);
        if (params.channel !== undefined) words.push(`=channel=${sanitizeValue(params.channel)}`);
        if (params.country !== undefined) words.push(`=country=${sanitizeValue(params.country)}`);
        if (params.txPower !== undefined) words.push(`=tx-power=${sanitizeValue(params.txPower)}`);
        if (words.length === 3) throw Object.assign(new Error('Nothing to change'), { code: 'bad_request' });
        const r = await api.cmd(words);
        if (r.type === 'trap') throw Object.assign(new Error(r.attributes.message || 'capsmanConfigSet failed'), { code: 'router_error' });
        return { ok: true, id };
      }

      case 'kickClient': {
        const mac = String(params.mac || '').toUpperCase();
        if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) {
          throw Object.assign(new Error('Valid MAC address required'), { code: 'bad_request' });
        }
        let kicked = 0;
        const hs = await api.cmd(['/ip/hotspot/active/print', `?mac-address=${mac}`]);
        for (const rec of (hs.records || [])) {
          await api.cmd(['/ip/hotspot/active/remove', `=.id=${rec['.id']}`]);
          kicked++;
        }
        const ppp = await api.cmd(['/ppp/active/print']);
        for (const rec of (ppp.records || [])) {
          // ppp active has no mac on all versions; match by name when mac absent
          if ((rec['caller-id'] || '').toUpperCase() === mac || (rec['mac-address'] || '').toUpperCase() === mac) {
            await api.cmd(['/ppp/active/remove', `=.id=${rec['.id']}`]);
            kicked++;
          }
        }
        return { ok: true, mac, kicked, note: kicked === 0 ? 'No active session with that MAC on this router' : undefined };
      }

      default:
        throw Object.assign(new Error(`Action '${action}' not implemented`), { code: 'bad_request' });
    }
  });
}

// ---------------------------------------------------------------------------
// Guided config sections (whitelisted paths + attribute keys)
// ---------------------------------------------------------------------------

const ID_RE = /^\*[0-9A-Fa-f]+$/;

function sanitizeValue(v) {
  const s = String(v);
  // Reject ALL control characters (incl. \r \n): RouterOS API words are
  // length-prefixed so injection is already hard, but multi-line values have
  // no legitimate use in the guided panels.
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(s)) {
    throw Object.assign(new Error('Control characters are not allowed in values'), { code: 'bad_request' });
  }
  if (s.length > 8192) throw Object.assign(new Error('Value too long'), { code: 'bad_request' });
  return s;
}

const CONFIG_SECTIONS = {
  interfaces: {
    list: ['/interface/print'],
    setPath: '/interface/set',
    setKeys: ['disabled', 'comment', 'mtu'],
    sensitiveStrip: []
  },
  addresses: {
    list: ['/ip/address/print'],
    addPath: '/ip/address/add',
    addKeys: ['address', 'interface', 'comment', 'network'],
    setPath: '/ip/address/set',
    setKeys: ['address', 'interface', 'comment', 'disabled'],
    removePath: '/ip/address/remove',
    risky: true
  },
  firewall: {
    list: ['/ip/firewall/filter/print'],
    addPath: '/ip/firewall/filter/add',
    addKeys: ['chain', 'action', 'src-address', 'dst-address', 'dst-port', 'protocol',
      'in-interface', 'out-interface', 'connection-state', 'comment', 'place', 'disabled'],
    setPath: '/ip/firewall/filter/set',
    setKeys: ['action', 'src-address', 'dst-address', 'dst-port', 'protocol', 'comment', 'disabled', 'place'],
    removePath: '/ip/firewall/filter/remove',
    risky: true
  },
  queues: {
    list: ['/queue/simple/print'],
    addPath: '/queue/simple/add',
    addKeys: ['name', 'target', 'max-limit', 'dst', 'comment', 'disabled'],
    setPath: '/queue/simple/set',
    setKeys: ['name', 'target', 'max-limit', 'dst', 'comment', 'disabled'],
    removePath: '/queue/simple/remove'
  },
  dhcp: {
    list: ['/ip/dhcp-server/lease/print'],
    addPath: '/ip/dhcp-server/lease/add',
    addKeys: ['address', 'mac-address', 'comment', 'server', 'disabled'],
    setPath: '/ip/dhcp-server/lease/set',
    setKeys: ['address', 'comment', 'disabled'],
    removePath: '/ip/dhcp-server/lease/remove'
  },
  wireguard: {
    list: ['/interface/wireguard/print'],
    setPath: '/interface/wireguard/set',
    setKeys: ['comment', 'disabled', 'listen-port'],
    // Never expose private keys to the UI
    sensitiveStrip: ['private-key']
  },
  wireguardPeers: {
    list: ['/interface/wireguard/peers/print'],
    addPath: '/interface/wireguard/peers/add',
    addKeys: ['interface', 'public-key', 'allowed-address', 'endpoint-address', 'endpoint-port', 'persistent-keepalive', 'comment'],
    setPath: '/interface/wireguard/peers/set',
    setKeys: ['allowed-address', 'endpoint-address', 'endpoint-port', 'persistent-keepalive', 'comment', 'disabled'],
    removePath: '/interface/wireguard/peers/remove',
    risky: true
  },
  capsmanConfigs: {
    list: ['/caps-man/configuration/print'],
    setPath: '/caps-man/configuration/set',
    setKeys: ['ssid', 'channel', 'country', 'tx-power', 'comment']
  },
  // RouterOS Hotspot server/profile controls. These are deliberately set-only:
  // the dashboard must not create/delete hotspot infrastructure implicitly.
  hotspotServers: {
    list: ['/ip/hotspot/print'],
    setPath: '/ip/hotspot/set',
    setKeys: ['name', 'interface', 'profile', 'address-pool', 'idle-timeout', 'keepalive-timeout', 'login-timeout', 'disabled'],
    risky: true
  },
  hotspotProfiles: {
    list: ['/ip/hotspot/profile/print'],
    setPath: '/ip/hotspot/profile/set',
    setKeys: ['name', 'dns-name', 'hotspot-address', 'html-directory', 'html-directory-override',
      'login-by', 'http-cookie-lifetime', 'use-radius', 'radius-accounting',
      'radius-interim-update', 'rate-limit', 'split-user-domain',
      'trial-uptime-limit', 'trial-uptime-reset', 'trial-user-profile'],
    risky: true
  }
};

function stripSensitive(records, section) {
  const keys = (CONFIG_SECTIONS[section] || {}).sensitiveStrip || [];
  if (keys.length === 0) return records;
  return records.map((rec) => {
    const out = { ...rec };
    for (const k of keys) delete out[k];
    return out;
  });
}

async function listConfigSection(device, section) {
  const def = CONFIG_SECTIONS[section];
  if (!def) throw Object.assign(new Error(`Unknown config section '${section}'`), { code: 'bad_request' });
  return withRouter(device, async (api) => {
    const r = await api.cmd(def.list);
    return stripSensitive(recordsOf(r, section), section);
  });
}

function buildAttrWords(def, kind, attrs) {
  const allowed = kind === 'add' ? def.addKeys : def.setKeys;
  if (!allowed) throw Object.assign(new Error(`${kind} is not allowed on this section`), { code: 'bad_request' });
  const words = [];
  for (const [key, value] of Object.entries(attrs || {})) {
    if (!allowed.includes(key)) {
      throw Object.assign(new Error(`Attribute '${key}' is not allowed on this section`), { code: 'bad_request' });
    }
    words.push(`=${key}=${sanitizeValue(value)}`);
  }
  return words;
}

async function mutateConfigSection(device, section, { op, id, attrs = {} }) {
  const def = CONFIG_SECTIONS[section];
  if (!def) throw Object.assign(new Error(`Unknown config section '${section}'`), { code: 'bad_request' });

  return withRouter(device, async (api) => {
    let words;
    if (op === 'add') {
      if (!def.addPath) throw Object.assign(new Error('add is not allowed on this section'), { code: 'bad_request' });
      words = [def.addPath, ...buildAttrWords(def, 'add', attrs)];
    } else if (op === 'set') {
      if (!def.setPath) throw Object.assign(new Error('set is not allowed on this section'), { code: 'bad_request' });
      if (!id || !ID_RE.test(id)) throw Object.assign(new Error('Valid item .id required'), { code: 'bad_request' });
      words = [def.setPath, `=.id=${id}`, ...buildAttrWords(def, 'set', attrs)];
    } else if (op === 'remove') {
      if (!def.removePath) throw Object.assign(new Error('remove is not allowed on this section'), { code: 'bad_request' });
      if (!id || !ID_RE.test(id)) throw Object.assign(new Error('Valid item .id required'), { code: 'bad_request' });
      words = [def.removePath, `=.id=${id}`];
    } else {
      throw Object.assign(new Error(`Unknown op '${op}'`), { code: 'bad_request' });
    }

    const r = await api.cmd(words);
    if (r.type === 'trap') {
      throw Object.assign(new Error(r.attributes.message || 'Router rejected the change'), { code: 'router_error' });
    }
    return { ok: true, op, section, response: r.attributes };
  });
}

// ---------------------------------------------------------------------------
// Config snapshots (text /export), restore, diff
// ---------------------------------------------------------------------------

async function exportSnapshot(device, nameHint = 'billing-snap') {
  const stamp = Date.now();
  const fileName = `${nameHint}-${stamp}`;
  return withRouter(device, async (api) => {
    // /export file=<name> creates <name>.rsc on the router
    const exp = await api.cmd(['/export', `=file=${fileName}`]);
    if (exp.type === 'trap') {
      throw Object.assign(new Error(exp.attributes.message || 'export failed'), { code: 'router_error' });
    }
    const fullName = `${fileName}.rsc`;

    const files = await api.cmd(['/file/print', `?name=${fullName}`, '=.proplist=.id,name,size']);
    const file = (files.records || [])[0];
    if (!file) throw Object.assign(new Error('Export file did not appear on the router'), { code: 'router_error' });

    const got = await api.cmd(['/file/get', `=.id=${file['.id']}`, '=.proplist=contents']);
    // Large files may arrive in multiple !re chunks — concatenate in order.
    const contents = (got.records || []).map((r) => r.contents || '').join('')
      || (got.attributes.contents || '');

    await api.cmd(['/file/remove', `=.id=${file['.id']}`]).catch(() => {});

    if (!contents.trim()) {
      throw Object.assign(new Error('Router returned an empty export'), { code: 'router_error' });
    }
    return { contents, fileName: fullName, sizeBytes: contents.length };
  });
}

async function importSnapshot(device, contents) {
  return withRouter(device, async (api) => {
    const fileName = `billing-restore-${Date.now()}.rsc`;
    const put = await api.cmd(['/file/set', `=name=${fileName}`, `=contents=${contents}`]);
    if (put.type === 'trap') {
      throw Object.assign(new Error(put.attributes.message || 'could not upload snapshot to router'), { code: 'router_error' });
    }
    const imp = await api.cmd(['/import', `=file-name=${fileName}`]);
    // Clean up regardless of import outcome
    try {
      const files = await api.cmd(['/file/print', `?name=${fileName}`, '=.proplist=.id']);
      const f = (files.records || [])[0];
      if (f) await api.cmd(['/file/remove', `=.id=${f['.id']}`]);
    } catch (_) {}
    return {
      ok: imp.type !== 'trap',
      importErrors: imp.type === 'trap' ? (imp.attributes.message || 'import reported errors') : null
    };
  });
}

/**
 * Line-oriented diff. Full LCS for configs up to MAX_LCS lines each;
 * falls back to order-preserving set-difference beyond that (exports can be
 * thousands of lines; LCS DP would be O(n*m)).
 */
function diffConfigs(oldText, newText) {
  const a = String(oldText).split('\n');
  const b = String(newText).split('\n');
  const MAX_LCS = 2500;

  if (a.length <= MAX_LCS && b.length <= MAX_LCS) {
    // Classic LCS DP
    const n = a.length, m = b.length;
    const dp = [];
    for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const removed = [], added = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { removed.push({ line: i + 1, text: a[i] }); i++; }
      else { added.push({ line: j + 1, text: b[j] }); j++; }
    }
    while (i < n) { removed.push({ line: i + 1, text: a[i++] }); }
    while (j < m) { added.push({ line: j + 1, text: b[j++] }); }
    return { method: 'lcs', oldLines: n, newLines: m, removed, added };
  }

  // Fallback: multiset difference preserving order
  const countB = new Map();
  for (const l of b) countB.set(l, (countB.get(l) || 0) + 1);
  const countA = new Map();
  for (const l of a) countA.set(l, (countA.get(l) || 0) + 1);
  const removed = [], added = [];
  a.forEach((l, idx) => {
    const inB = countB.get(l) || 0;
    const seen = (removed._seen = removed._seen || new Map()).get(l) || 0;
    if (seen >= inB) removed.push({ line: idx + 1, text: l });
    removed._seen.set(l, seen + 1);
  });
  b.forEach((l, idx) => {
    const inA = countA.get(l) || 0;
    const seen = (added._seen = added._seen || new Map()).get(l) || 0;
    if (seen >= inA) added.push({ line: idx + 1, text: l });
    added._seen.set(l, seen + 1);
  });
  delete removed._seen; delete added._seen;
  return { method: 'multiset', oldLines: a.length, newLines: b.length, removed, added };
}

module.exports = {
  routerTarget,
  withRouter,
  recordsOf,
  discover,
  runAction,
  listConfigSection,
  mutateConfigSection,
  exportSnapshot,
  importSnapshot,
  diffConfigs,
  sanitizeValue,
  buildAttrWords,
  CONFIG_SECTIONS,
  ACTION_WHITELIST,
  compareRouterOSVersions
};
