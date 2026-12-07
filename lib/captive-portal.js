function invalid(error) {
  return { ok: false, error };
}

function normalizeHttpsAssetUrl(value, fieldName) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string' || value.length > 2048) return invalid(fieldName + ' must be a valid HTTPS URL');
  let parsed;
  try { parsed = new URL(value); } catch (_) { return invalid(fieldName + ' must be a valid HTTPS URL'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return invalid(fieldName + ' must use HTTPS and cannot contain embedded credentials');
  }
  return { ok: true, value: parsed.toString() };
}

function normalizeLoginOrigins(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: [] };
  if (!Array.isArray(value) || value.length > 20) return invalid('allowedLoginOrigins must be an array of up to 20 HTTPS origins');
  const origins = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length > 255) return invalid('Each trusted login origin must be a valid HTTPS origin');
    let parsed;
    try { parsed = new URL(entry); } catch (_) { return invalid('Each trusted login origin must be a valid HTTPS origin'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
        parsed.pathname !== '/' || parsed.search || parsed.hash) {
      return invalid('Trusted login origins must be HTTPS origins without paths or credentials');
    }
    if (!origins.includes(parsed.origin)) origins.push(parsed.origin);
  }
  return { ok: true, value: origins };
}

function validateCaptivePortalSettings(input = {}) {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const welcomeMessage = typeof body.welcomeMessage === 'string' ? body.welcomeMessage.trim() : '';
  const termsText = typeof body.termsText === 'string' ? body.termsText : '';
  const supportContact = typeof body.supportContact === 'string' ? body.supportContact.trim() : '';
  const primaryColor = typeof body.primaryColor === 'string' ? body.primaryColor.toUpperCase() : '#2563EB';
  const allowedLoginOrigins = normalizeLoginOrigins(body.allowedLoginOrigins);

  if (typeof body.enabled !== 'boolean') return invalid('enabled must be true or false');
  if (!title || title.length > 120) return invalid('Portal title is required and must be 120 characters or fewer');
  if (!welcomeMessage || welcomeMessage.length > 500) return invalid('Welcome message is required and must be 500 characters or fewer');
  if (termsText.length > 5000) return invalid('Terms text must be 5000 characters or fewer');
  if (supportContact.length > 120) return invalid('Support contact must be 120 characters or fewer');
  if (!/^#[0-9A-F]{6}$/.test(primaryColor)) return invalid('Primary color must be a six-digit hex color');
  if (!allowedLoginOrigins.ok) return allowedLoginOrigins;

  const logo = normalizeHttpsAssetUrl(body.logoUrl, 'logoUrl');
  if (!logo.ok) return logo;
  const background = normalizeHttpsAssetUrl(body.backgroundUrl, 'backgroundUrl');
  if (!background.ok) return background;

  return {
    ok: true,
    value: {
      enabled: body.enabled, title, welcomeMessage,
      termsText, supportContact, primaryColor,
      logoUrl: logo.value, backgroundUrl: background.value,
      allowedLoginOrigins: allowedLoginOrigins.value
    }
  };
}

module.exports = { validateCaptivePortalSettings };
