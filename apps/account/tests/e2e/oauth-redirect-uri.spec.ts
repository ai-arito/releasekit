import { expect, test } from '@playwright/test';
import { isAllowedOAuthRedirectUri } from '../../worker/core/oauth-redirect';

test('OAuth redirect parsing rejects controls, fragments, credentials and unsafe schemes', () => {
  for (const uri of [
    '', 'not a URL', 'https://client.example/cb#', 'https://name:password@client.example/cb',
    'http://127.1/cb', 'http://2130706433/cb', 'http://127.0.0.1.:8080/cb',
    'javascript:alert(1)', 'DATA:text/plain,hello', 'vbscript:test', 'file:///cb', 'mailto:user@example.com', 'blob:https://example.org/id',
  ]) expect(isAllowedOAuthRedirectUri(uri), uri).toBe(false);
  for (let code = 0; code <= 0x9f; code++) {
    if (code > 0x1f && code < 0x7f) continue;
    expect(isAllowedOAuthRedirectUri('https://client.example/' + String.fromCharCode(code)), String(code)).toBe(false);
  }
  for (const uri of ['https://example.org/cb?q=%23', 'vscode://app/cb', 'openbot://app/cb', 'com.example.app:/oauth']) {
    expect(isAllowedOAuthRedirectUri(uri), uri).toBe(true);
  }
});
