# Captive portal management (RouterOS Hotspot)

## Scope

The router configuration workspace now exposes two additional read/edit-only sections:

- **Hotspot Servers** — reads `/ip/hotspot/print`; edits an existing server's name, interface, profile, address pool, timeouts and disabled state.
- **Captive Portal Profiles** — reads `/ip/hotspot/profile/print`; edits an existing profile's DNS name, hotspot address, HTML directory references, login methods, cookie lifetime, RADIUS authentication/accounting, interim updates, rate limit and trial settings.

The feature deliberately does not create or delete Hotspot servers/profiles. It does not upload, overwrite or delete HTML assets on the router. Those files remain in the router's configured `html-directory` / `html-directory-override` and must be installed through the operator's established RouterOS file-management process.

## Safety

- Only existing records with a valid RouterOS item ID can be edited.
- All attributes are allowlisted; values pass the shared scalar/control-character validation.
- Both sections are marked risky. A pre-change configuration snapshot must succeed before a change is sent, and a five-minute rollback job is armed by default.
- Changes are tenant-scoped to the selected router and audited in router operation history.
- No live router was contacted or modified during repository development.

## Recommended setup sequence

1. Confirm the target router is online and has a recent known-good configuration backup.
2. Review the existing Hotspot Server and Captive Portal Profile records.
3. Verify the server is assigned to the intended profile and LAN interface.
4. Configure the DNS name and ensure the name resolves to the hotspot router from the client network.
5. Keep RADIUS authentication/accounting enabled when using LatencyBill for subscriber authentication and session accounting.
6. Adjust login methods only after checking the client device/browser compatibility and the router's certificate/TLS setup.
7. Apply one change at a time, test a controlled client, and confirm the rollback job only after successful verification.

## Not included in this increment

A visual portal-page editor, hosted external login page, HTML package generation/upload, voucher checkout branding, and multi-router bulk profile deployment are separate follow-up work. The current increment manages RouterOS server/profile settings only.
