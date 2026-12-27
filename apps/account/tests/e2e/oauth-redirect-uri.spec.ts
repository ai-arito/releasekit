import { createHash } from 'node:crypto';
import { createOAuthAuthorization } from '../../worker/core/oauth';
import { expect, test } from '@playwright/test';
import { CompactSign, exportJWK, generateKeyPair } from 'jose';
import { managedIntegrationSchema } from '../../worker/core/circle-integrations';
import { openTestDatabase } from './support/fixtures';
import { sha256Base64Url } from './support/account-worker';
import { EmailVerificationError, parseIssuerKeys, resolveIssuerJwksUrl, verifyCompactSignature } from '../../worker/core/email-verification';
import { isAllowedOAuthRedirectUri, isAllowedWebOAuthRedirectUri } from '../../worker/core/oauth-redirect';

test('OAuth redirect parsing rejects controls, fragments, credentials and unsafe schemes', () => {
  for (const uri of [
    '', 'not a URL', 'https://client.example/cb#', 'https://name:password@client.example/cb',
    'http://127.1/cb', 'http://2130706433/cb', 'http://127.0.0.1.:8080/cb',
    'ftp://attacker.example/steal', 'ws://attacker.example/steal', 'wss://attacker.example/steal',
    'gopher://attacker.example/steal', 'intent://attacker.example/cb;scheme=http;end', 'about:blank', 'tel:123',
    'openbot://user:pass@app/cb', 'com.example.app://user:pass@cb', 'cursor://app/cb#frag', 'unknown://app/cb',
    'javascript:alert(1)', 'DATA:text/plain,hello', 'vbscript:test', 'file:///cb', 'mailto:user@example.com', 'blob:https://example.org/id',
  ]) expect(isAllowedOAuthRedirectUri(uri), uri).toBe(false);
  for (let code = 0; code <= 0x9f; code++) {
    if (code > 0x1f && code < 0x7f) continue;
    expect(isAllowedOAuthRedirectUri('https://client.example/' + String.fromCharCode(code)), String(code)).toBe(false);
  }
  for (const uri of [
    'https://example.org/cb?q=%23', 'http://localhost:3000/cb', 'http://127.0.0.1:8080/cb', 'http://[::1]:8080/cb',
    'vscode://app/cb', 'vscode-insiders://app/cb', 'cursor://app/cb', 'windsurf://app/cb', 'zed://app/cb',
    'openbot://app/cb', 'claude://app/cb', 'chatgpt://app/cb', 'raycast://app/cb', 'antigravity://app/cb',
    'com.example.app:/oauth',
  ]) {
    expect(isAllowedOAuthRedirectUri(uri), uri).toBe(true);
  }
});

const whitespaceUris = [
  ' https://example.com/cb', 'https://example.com/cb ', 'http://localhost:3000/cb ',
  ' openbot://app/cb', 'com.example.app:/oauth ', 'https://example.com/cb\u3000', 'https://example.com/a b',
];

test('OAuth redirects reject raw whitespace before URL normalization', () => {
  for (const uri of whitespaceUris) {
    expect(isAllowedOAuthRedirectUri(uri), JSON.stringify(uri)).toBe(false);
    expect(isAllowedWebOAuthRedirectUri(uri), JSON.stringify(uri)).toBe(false);
  }
  expect(isAllowedOAuthRedirectUri('https://example.com/a%20b')).toBe(true);
});

test('managed OAuth redirects require HTTPS or canonical loopback HTTP', () => {
  const accepts = (uri: string) => managedIntegrationSchema.safeParse({
    name: 'OAuth test', mode: 'user_authorized', permissions: ['work.view'], redirectUris: [uri],
  }).success;
  for (const uri of [
    ...whitespaceUris,
    'https://user:pass@example.com/cb', 'https://example.com/cb#frag', 'http://2130706433:8080/cb',
    'http://127.1/cb', 'http://127.0.0.1.:8080/cb', 'openbot://app/cb', 'com.example.app:/oauth',
  ]) {
    expect(isAllowedWebOAuthRedirectUri(uri), uri).toBe(false);
    expect(accepts(uri), JSON.stringify(uri)).toBe(false);
  }
  for (const uri of ['https://example.com/cb', 'http://127.0.0.1:8080/cb', 'http://[::1]:8080/cb']) {
    expect(isAllowedWebOAuthRedirectUri(uri), uri).toBe(true);
    expect(accepts(uri), uri).toBe(true);
  }
});

test('EVP accepts 16 issuer keys and rejects 17', () => {
  const keys = Array.from({ length: 17 }, (_, index) => ({ kty: 'EC', kid: String(index) }));
  expect(parseIssuerKeys({ keys: keys.slice(0, 16) })).toHaveLength(16);
  expect(() => parseIssuerKeys({ keys })).toThrow('KEY_INVALID');
});

test('EVP checks only the first five candidates after kid selection', async () => {
  const alg = 'ES256';
  const signer = await generateKeyPair(alg);
  const other = await generateKeyPair(alg);
  const correct = { ...await exportJWK(signer.publicKey), kty: 'EC', kid: 'issuer' };
  const wrong = { ...await exportJWK(other.publicKey), kty: 'EC', kid: 'issuer' };
  const compact = await new CompactSign(new TextEncoder().encode('credential')).setProtectedHeader({ alg }).sign(signer.privateKey);
  const separator = compact.lastIndexOf('.');
  const data = compact.slice(0, separator);
  const signature = compact.slice(separator + 1);
  const five = [wrong, wrong, wrong, wrong, correct];
  expect(await verifyCompactSignature(data, signature, alg, five)).toBe(true);
  expect(await verifyCompactSignature(data, signature, alg, [wrong, ...five])).toBe(false);
  expect(await verifyCompactSignature(data, signature, alg, [wrong, ...five], 'issuer')).toBe(false);
  expect(await verifyCompactSignature(data, signature, alg, [{ ...wrong, kid: 'other' }, ...five], 'issuer')).toBe(true);
});

test('Discord authorization binds the code to the verifier', async () => {
  const env = {
    APP_ORIGIN: 'https://example.com', DISCORD_CLIENT_ID: 'client', DISCORD_CLIENT_SECRET: 'test',
  };
  const { url, codeVerifier } = await createOAuthAuthorization(env as Parameters<typeof createOAuthAuthorization>[0], 'discord');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(codeVerifier).digest('base64url'));
});

test('registration explains permitted redirect schemes', async ({ request }) => {
  const response = await request.post('/oauth/register', {
    data: { client_name: 'Redirect test', redirect_uris: ['ftp://example.com/cb'], token_endpoint_auth_method: 'none' },
  });
  expect(response.status()).toBe(400);
  expect(await response.json()).toMatchObject({
    error: 'invalid_client_metadata',
    error_description: 'redirect_uri must be an HTTPS URL, a loopback HTTP URL (localhost, 127.0.0.1, [::1]), or an allowed native app custom scheme without userinfo or fragments.',
  });
});

test('EVP binds JWKS to the delegated issuer or its subdomains', () => {
  expect(resolveIssuerJwksUrl('https://EXAMPLE.com./keys', 'example.com').href).toBe('https://example.com/keys');
  expect(resolveIssuerJwksUrl('https://keys.example.com/jwks', 'Example.COM.').hostname).toBe('keys.example.com');
  for (const uri of [
    'https://other.example/keys', 'https://evil-example.com/keys', 'https://example.com.other.example/keys',
    'http://example.com/keys', 'https://example.com:8443/keys', 'https://example.com:443/keys',
    'https://user:pass@example.com/keys', 'https://example.com../keys', 'https://keys..example.com/keys',
  ]) {
    expect(() => resolveIssuerJwksUrl(uri, 'example.com'), uri).toThrow(
      expect.objectContaining({ name: EmailVerificationError.name, code: 'METADATA_INVALID' }),
    );
  }
});

test('EVP rejects IPs, localhost and empty labels even when the issuer matches', () => {
  for (const host of ['127.0.0.1', 'localhost', 'keys.localhost', 'example.com..']) {
    expect(() => resolveIssuerJwksUrl('https://' + host + '/keys', host), host).toThrow(EmailVerificationError);
  }
});

test('Discord callback consumes the saved flow only for matching state', async ({ request }) => {
  const state = crypto.randomUUID();
  const db = openTestDatabase('users');
  try {
    db.prepare(`INSERT INTO oauth_flows
      (state_hash, provider, code_verifier, mode, created_at, expires_at, return_to)
      VALUES (?, 'discord', 'verifier', 'login', ?, ?, '/app')`)
      .run(sha256Base64Url(state), Date.now(), Date.now() + 60_000);
  } finally {
    db.close();
  }

  const callback = '/api/v1/auth/oauth/discord/callback?error=access_denied';
  for (const [cookie, query, expected] of [
    ['x' + state.slice(1), state, 'cancelled'],
    [state + 'x', state, 'cancelled'],
    ['', state, 'cancelled'],
    [state, '', 'cancelled'],
    [state, state, 'cancelled&next=%2Fapp'],
    [state, state, 'OAUTH_FLOW_EXPIRED'],
  ]) {
    const response = await request.get(callback + (query ? '&state=' + query : ''), {
      headers: cookie ? { Cookie: '__Host-account_oauth=' + cookie } : {},
      maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    const redirect = response.headers().location;
    if (!redirect) throw new Error('Missing OAuth redirect');
    const location = new URL(redirect);
    expect(location.pathname + location.search).toBe('/login?error=' + expected);
  }
});
