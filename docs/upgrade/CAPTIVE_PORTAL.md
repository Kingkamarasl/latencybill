# Captive portal

## What this stage adds

- Tenant-specific captive portal branding and copy.
- Public portal configuration endpoint: `GET /api/portal/:subdomain/config`.
- Tenant-scoped settings API: `GET /api/portal/settings` and `PUT /api/portal/settings`.
- A public hosted login page at `/portal/:subdomain`.
- HTTPS-only logo/background asset URLs, validated primary color and bounded text fields.
- An explicit allowlist of trusted HTTPS RouterOS login origins.
- Portal settings changes are written to the existing audit log.

The public login form will submit credentials only when the incoming `link-login-only` URL origin exactly matches an origin in the tenant allowlist. If no origin is configured or a URL does not match, the portal refuses to submit the credentials. Configure the exact origin (scheme, host and optional port), for example `https://10.10.0.1` or `https://hotspot.example.net:8443`.

## RouterOS integration model

The hosted page is an external presentation layer. It reads RouterOS Hotspot query parameters and submits the username/password form directly to the RouterOS `link-login-only` URL. LatencyBill does not receive or store those submitted credentials; RouterOS continues to authenticate users through the existing RADIUS service.

The hotspot's local `login.html` must redirect to the hosted URL and pass through `link-login-only`, `link-orig`, `username`, and `error`. Example redirect template (replace the host and tenant subdomain):

```html
<!doctype html>
<html>
<head><meta charset="utf-8"><title>Connecting…</title></head>
<body>
<p>Opening the Wi-Fi sign-in page…</p>
<form id="portal-redirect" method="get"
      action="https://YOUR-LATENCYBILL-HOST/portal/YOUR-TENANT-SUBDOMAIN">
  <input type="hidden" name="link-login-only" value="$(link-login-only)">
  <input type="hidden" name="link-orig" value="$(link-orig)">
  <input type="hidden" name="username" value="$(username)">
  <input type="hidden" name="error" value="$(error)">
  <input type="hidden" name="chap-id" value="$(chap-id)">
  <input type="hidden" name="chap-challenge" value="$(chap-challenge)">
</form>
<script>document.getElementById('portal-redirect').submit();</script>
</body>
</html>
```

Before authentication, add the hosted portal hostname (and any logo/background CDN hostnames) to the MikroTik Hotspot walled-garden allowlist. Otherwise clients cannot load the external page or its assets while they are still captive. Do not allowlist broad wildcard domains.

Configure a valid HTTPS certificate for the Hotspot router and use the RouterOS HTTPS login method. The current hosted page intentionally does not calculate an HTTP-CHAP response; if RouterOS sends a CHAP challenge, the page asks the operator to configure HTTPS/PAP-compatible login rather than submitting an incorrect password response. Do not use an unencrypted public Wi-Fi login.

## Current limitations
The terms checkbox is a client-side gate before form submission; because credentials are posted directly to the router, this version does not persist an auditable terms-acceptance record. Do not treat it as proof of consent. A future consent ledger can record acceptance metadata separately without collecting the user's password.


- The page supports existing RADIUS username/password authentication.
- Voucher-code-only authentication is not enabled by this stage. It requires a separate, atomic voucher-to-RADIUS account/session design and must not be simulated by treating a voucher code as a password.
- The portal does not inspect user browsing content or bypass HTTPS.
- A public portal URL is available only when the tenant has a valid subdomain and the portal is enabled.

Migration `015_captive_portal_settings.sql` adds only the tenant portal settings table. It does not modify customer credentials, voucher redemption or RADIUS authentication records.
