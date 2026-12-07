const crypto = require('crypto');

function normalizeDomain(value) {
  const domain = String(value || '').trim().toLowerCase().replace(/\.$/, '');
  if (!domain || domain.length > 253 || domain.startsWith('.') || domain.endsWith('.')) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((label) =>
    !label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
  )) return null;
  return domain;
}

function validateNetworkPolicyInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Request body must be an object' };
  }
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (!name || name.length > 80) return { ok: false, error: 'Policy name is required and must be 80 characters or fewer' };
  if (description.length > 500) return { ok: false, error: 'Description must be 500 characters or fewer' };
  if (!Array.isArray(input.blockedDomains) || input.blockedDomains.length > 100) {
    return { ok: false, error: 'blockedDomains must be an array of up to 100 domains' };
  }
  const blockedDomains = [];
  for (const item of input.blockedDomains) {
    const domain = normalizeDomain(item);
    if (!domain) return { ok: false, error: 'Every blocked domain must be a valid domain name (no URL, IP or wildcard)' };
    if (!blockedDomains.includes(domain)) blockedDomains.push(domain);
  }
  return { ok: true, value: { name, description, blockedDomains } };
}

function policyAddressListName(policyId) {
  return 'lbp_' + String(policyId).replace(/-/g, '').slice(0, 12).toLowerCase();
}

function domainAddressListName(domain) {
  const hash = crypto.createHash('sha256').update(domain).digest('hex').slice(0, 12);
  return 'lbd_' + hash;
}

function buildRouterPolicyScript(policies = []) {
  const active = policies.filter((policy) => policy.is_active !== false && Array.isArray(policy.blocked_domains || policy.blockedDomains));
  if (active.length > 50) throw new Error('A tenant can sync at most 50 active network policies at once');

  const allDomains = [...new Set(active.flatMap((policy) => policy.blocked_domains || policy.blockedDomains || []))]
    .map(normalizeDomain).filter(Boolean).sort();
  if (allDomains.length > 300) throw new Error('A tenant can sync at most 300 unique blocked domains at once');
  const totalRules = active.reduce((sum, policy) => sum + (policy.blocked_domains || policy.blockedDomains || []).length, 0);
  if (totalRules > 500) throw new Error('A tenant can sync at most 500 policy-domain firewall rules at once');

  const desiredDnsComments = [];
  const desiredFirewallComments = [];
  const lines = [
    '# LatencyBill DNS/domain policy rules',
    '# Review the router DNS and firewall prerequisites before importing.',
    '# Clients must use this router for DNS; this script does not force DNS or block DoH.',
    ':if ([/ip/dns/get allow-remote-requests] = no) do={ :error "Enable router DNS for LAN clients and secure WAN DNS input before applying LatencyBill policies." }'
  ];

  for (const domain of allDomains) {
    const listName = domainAddressListName(domain);
    const hash = listName.slice(4);
    const comment = 'LatencyBill:domain:' + hash;
    desiredDnsComments.push(comment);
    lines.push(
      `:if ([:len [/ip/dns/static/find where name="${domain}" and comment="${comment}"]] = 0) do={`,
      `  :if ([:len [/ip/dns/static/find where name="${domain}"]] > 0) do={ :error "DNS static record conflict for ${domain}; review it manually before syncing." }`,
      `  /ip/dns/static/add name="${domain}" type=FWD address-list="${listName}" match-subdomain=yes comment="${comment}"`,
      `} else={ /ip/dns/static/set [find where comment="${comment}"] name="${domain}" type=FWD address-list="${listName}" match-subdomain=yes disabled=no }`
    );
  }

  for (const policy of active) {
    const sourceList = policy.address_list_name || policyAddressListName(policy.id);
    const policyId = String(policy.id).replace(/-/g, '').toLowerCase();
    for (const domain of (policy.blocked_domains || policy.blockedDomains || []).map(normalizeDomain).filter(Boolean)) {
      const destinationList = domainAddressListName(domain);
      const domainHash = destinationList.slice(4);
      const comment = `LatencyBill:policy:${policyId}:${domainHash}`;
      desiredFirewallComments.push(comment);
      lines.push(
        `:if ([:len [/ip/firewall/filter/find where comment="${comment}"]] = 0) do={`,
        `  /ip/firewall/filter/add chain=forward action=drop src-address-list="${sourceList}" dst-address-list="${destinationList}" comment="${comment}" place-before=0`,
        `} else={ /ip/firewall/filter/set [find where comment="${comment}"] chain=forward action=drop src-address-list="${sourceList}" dst-address-list="${destinationList}" disabled=no place-before=0 }`
      );
    }
  }

  const dnsKeepCondition = desiredDnsComments.length
    ? desiredDnsComments.map((comment) => `$c != "${comment}"`).join(' && ')
    : 'true';
  const firewallKeepCondition = desiredFirewallComments.length
    ? desiredFirewallComments.map((comment) => `$c != "${comment}"`).join(' && ')
    : 'true';

  lines.push(
    ':foreach i in=[/ip/firewall/filter/find where comment~"^LatencyBill:policy:"] do={',
    '  :local c [/ip/firewall/filter/get $i comment]',
    `  :if (${firewallKeepCondition}) do={ /ip/firewall/filter/remove $i }`,
    '}',
    ':foreach i in=[/ip/dns/static/find where comment~"^LatencyBill:domain:"] do={',
    '  :local c [/ip/dns/static/get $i comment]',
    `  :if (${dnsKeepCondition}) do={ /ip/dns/static/remove $i }`,
    '}'
  );

  return lines.join('\n');
}

module.exports = {
  normalizeDomain,
  validateNetworkPolicyInput,
  policyAddressListName,
  domainAddressListName,
  buildRouterPolicyScript
};
