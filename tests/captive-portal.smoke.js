const assert = require('assert');
const { validateCaptivePortalSettings } = require('../lib/captive-portal');

const valid = validateCaptivePortalSettings({
  enabled: true,
  title: 'KonneH Guest Wi-Fi',
  welcomeMessage: 'Welcome. Sign in to continue.',
  logoUrl: 'https://cdn.example.com/logo.png',
  backgroundUrl: 'https://cdn.example.com/bg.jpg',
  primaryColor: '#1E88E5',
  termsText: 'Use this service responsibly.',
  supportContact: '+231 770 000 000',\n  allowedLoginOrigins: ['https://10.10.0.1', 'https://wifi.example.com:8443']
});
assert.strictEqual(valid.ok, true);
assert.strictEqual(valid.value.title, 'KonneH Guest Wi-Fi');
assert.strictEqual(valid.value.primaryColor, '#1E88E5');
assert.strictEqual(valid.value.logoUrl, 'https://cdn.example.com/logo.png');\nassert.deepStrictEqual(valid.value.allowedLoginOrigins, ['https://10.10.0.1', 'https://wifi.example.com:8443']);

for (const input of [
  { enabled: 'true', title: 'Wi-Fi', welcomeMessage: 'Hello' },
  { enabled: true, title: '', welcomeMessage: 'Hello' },
  { enabled: true, title: 'Wi-Fi', welcomeMessage: '' },
  { enabled: true, title: 'Wi-Fi', welcomeMessage: 'Hello', primaryColor: 'blue' },
  { enabled: true, title: 'Wi-Fi', welcomeMessage: 'Hello', logoUrl: 'http://cdn.example.com/logo.png' },
  { enabled: true, title: 'Wi-Fi', welcomeMessage: 'Hello', logoUrl: 'https://user:pass@example.com/logo.png' },\n  { enabled: true, title: 'Wi-Fi', welcomeMessage: 'Hello', allowedLoginOrigins: ['http://10.10.0.1'] },\n  { enabled: true, title: 'Wi-Fi', welcomeMessage: 'Hello', allowedLoginOrigins: ['https://10.10.0.1/login'] },
  { enabled: true, title: 'Wi-Fi', welcomeMessage: 'Hello', termsText: 'x'.repeat(5001) }
]) {
  assert.strictEqual(validateCaptivePortalSettings(input).ok, false, JSON.stringify(input).slice(0, 100));
}

const optionalAssets = validateCaptivePortalSettings({
  enabled: false, title: 'Guest', welcomeMessage: 'Please sign in.'
});
assert.strictEqual(optionalAssets.ok, true);
assert.strictEqual(optionalAssets.value.logoUrl, null);
assert.strictEqual(optionalAssets.value.backgroundUrl, null);\nassert.deepStrictEqual(optionalAssets.value.allowedLoginOrigins, []);

console.log('captive portal settings validation smoke tests passed');
