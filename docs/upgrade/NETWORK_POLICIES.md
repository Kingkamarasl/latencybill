# Per-subscriber domain and application restrictions

## What this feature does

- Stores tenant-scoped network policies containing blocked domain names.
- Assigns one policy to a customer.
- Includes the assigned policy's RouterOS firewall address-list name in RADIUS Access-Accept using MikroTik vendor attribute 19 (`Mikrotik-Address-List`).
- Records the policy on each RADIUS session so an unacknowledged disconnect cannot be mistaken for a policy change.
- Generates a reviewable RouterOS `.rsc` script for one selected tenant router. The script adds DNS static FWD entries and per-policy firewall drop rules, then removes stale rules managed by LatencyBill.
- Changing a customer's policy requests disconnect of current sessions. A session is marked inactive only after the router acknowledges the Disconnect-Request.

## Router prerequisites

Target RouterOS 7.x and test on one non-critical router first.

1. Confirm RouterOS DNS is configured to resolve for LAN clients.
2. Set the DHCP network's DNS server to the router's LAN IP (or configure the Hotspot clients to use the router DNS).
3. Before enabling `allow-remote-requests=yes`, ensure firewall input rules deny unsolicited UDP/TCP port 53 from WAN interfaces. Do not expose the router as an open resolver.
4. Ensure clients' DNS requests actually reach the router. This feature does not automatically redirect all DNS traffic or block DoH/DoT.
5. In LatencyBill → Network Policies, create policies, assign them to customers, select a target router and download the generated script.
6. Review the script and import it on each tenant router. Re-run it after policy changes so stale LatencyBill-managed rules are removed.
7. Disconnect/reconnect a test subscriber and verify the RADIUS session receives the policy before applying to production users.

The script checks that `allow-remote-requests` is enabled and stops before making changes if it is not. It does not enable DNS, alter DHCP, change firewall input rules, or run commands against routers from the web application.

## Enforcement model

- The RADIUS reply assigns the client's active IP to a policy-specific source address list using `Mikrotik-Address-List`.
- A DNS static `type=FWD` entry with `address-list` and `match-subdomain=yes` tracks resolved IP addresses for each blocked domain.
- A firewall forward-chain rule drops traffic from the policy source list to that domain's destination address list.
- One DNS destination list is created per domain, so different policies can block different domain sets without broadening every policy to the tenant-wide union.
- The generated script uses comments prefixed `LatencyBill:` to identify only rules and DNS entries owned by this feature. New rules are created before stale managed rules are cleaned up.

## Limitations

This is DNS/domain-based filtering, not deep packet inspection:
- It does not reliably block applications that use hard-coded IP addresses, VPNs, encrypted DNS, alternate resolvers, or unlisted service domains.
- Shared CDN/API domains can cause collateral blocking. Starter domain lists are examples and are not complete application signatures.
- A DNS lookup is not proof that a person visited a site. DNS activity is a separate optional telemetry feature.
- Domain blocks can be delayed by client/router DNS caches and existing connections.
- RouterOS version and firewall order differ between installations. Review the generated script and verify on a test router before rolling it out.

## Safety

- Tenant ownership is enforced for policies, customers, routers and assignments.
- Policy assignment and changes are audited.
- Active sessions are tracked with the policy they received at authentication. A policy cannot be deleted while an active session still references it.
- No RouterOS commands are executed automatically by this feature; the operator reviews and manually imports the generated script.
- No production migration or live router configuration has been applied.

## References

- MikroTik DNS static entries and the `address-list` / `match-subdomain` properties: https://help.mikrotik.com/docs/spaces/ROS/pages/37748767/DNS
- MikroTik RADIUS vendor attribute 19 (`Mikrotik-Address-List`): https://help.mikrotik.com/docs/spaces/ROS/pages/2555940/User%2BManager
- MikroTik firewall address lists: https://manual.mikrotik.com/docs/firewall-and-quality-of-service/firewall/address-lists/
