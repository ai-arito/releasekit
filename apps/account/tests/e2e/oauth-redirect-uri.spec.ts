import { createHash } from 'node:crypto';
import { createOAuthAuthorization } from '../../worker/core/oauth';
import { expect, test } from '@playwright/test';
import { CompactSign, exportJWK, generateKeyPair } from 'jose';
import { managedIntegrationSchema } from '../../worker/core/circle-integrations';
import { parseIssuerKeys, verifyCompactSignature } from '../../worker/core/email-verification';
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
