function invalid(error) {
  return { ok: false, error };
}

function normalizeHttpsAssetUrl(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 2048) return invalid(fieldName + ' must be a valid HTTPS URL');
  let parsed;
  try { parsed = new URL(value); } catch (_) { return invalid(fieldName + ' must be a valid HTTPS URL'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return invalid(fieldName + ' must use HTTPS and cannot contain embedded credentials');
  }
  return { ok: true, value: parsed.toString() };
}

function validateCaptivePortalSettings(input = {}) {
  const body = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const welcomeMessage = typeof body.welcomeMessage === 'string' ? body.welcomeMessage.trim() : '';
  const termsText = typeof body.termsText === 'string' ? body.termsText : '';
  const supportContact = typeof body.supportContact === 'string' ? body.supportContact.trim() : '';
  const primaryColor = typeof body.primaryColor === 'string' ? body.primaryColor.toUpperCase() : '#2563EB';

  if (typeof body.enabled !== 'boolean') return invalid('enabled must be true or false');
  if (!title || title.length > 120) return invalid('Portal title is required and must be 120 characters or fewer');
  if (!welcomeMessage || welcomeMessage.length > 500) return invalid('Welcome message is required and must be 500 characters or fewer');
  if (termsText.length > 5000) return invalid('Terms text must be 5000 characters or fewer');
  if (supportContact.length > 120) return invalid('Support contact must be 120 characters or fewer');
  if (!/^#[0-9A-F]{6}$/.test(primaryColor)) return invalid('Primary color must be a six-digit hex color');

  const logo = normalizeHttpsAssetUrl(body.logoUrl, 'logoUrl');
  if (!logo.ok) return logo;
  const background = normalizeHttpsAssetUrl(body.backgroundUrl, 'backgroundUrl');
  if (!background.ok) return background;

  return {
    ok: true,
    value: {
      enabled: body.enabled, title, welcomeMessage,
      termsText, supportContact, primaryColor,
      logoUrl: logo.value, backgroundUrl: background.value
    }
  };
}

module.exports = { validateCaptivePortalSettings };
