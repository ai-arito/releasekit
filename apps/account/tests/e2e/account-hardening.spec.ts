import { globSync } from 'node:fs';
import { expect, test } from './support/fixtures';

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).hostname === 'localhost'
    ? route.continue() : route.abort());
});

for (const [next, destination] of [
  ['//example.com', null], ['', null], ['https://evil.com', null],
  ['/app/links', '/app/links'], ['/app', '/app?from=account'],
] as const) {
  test(`expired session preserves only safe next paths: "${next}"`, async ({ page }) => {
    const errors: Error[] = [];
    page.on('pageerror', error => errors.push(error));
    for (const [name, path] of [
      ['ログインして再開', destination ? '/login?next=' + encodeURIComponent(destination) : '/login'],
      ['再試行', destination ?? '/app'],
    ] as const) {
      await page.goto('/expired?next=' + encodeURIComponent(next));
      await expect(page.getByText('有効期限が切れました', { exact: true })).toBeVisible();
      await Promise.all([page.waitForURL(path), page.getByRole('button', { name }).click()]);
    }
    expect(errors).toEqual([]);
  });
}

test('integration docs ignore malformed hashes and render safe Markdown links', async ({ page }) => {
  const errors: Error[] = [];
  page.on('pageerror', error => errors.push(error));
  await page.route('**/docs/integrations/setup.md', route => route.fulfill({
    contentType: 'text/markdown; charset=utf-8',
    body: '# Guide\n\n[bad](//example.com) [ok](/terms) [ext](https://example.com)',
  }));
  await page.goto('/docs/integrations#%E0');
  const body = page.locator('.docs-body');
  await expect(body).toContainText('bad');
  await expect(body.getByRole('link', { name: 'bad' })).toHaveCount(0);
  await expect(body.getByRole('link', { name: 'ok' })).toHaveAttribute('href', '/terms');
  await expect(body.getByRole('link', { name: 'ext' })).toHaveAttribute('href', 'https://example.com');
  expect(errors).toEqual([]);
});

test('client build ships JavaScript without source maps', () => {
  expect(globSync('dist/client/**/*.js').length).toBeGreaterThan(0);
  expect(globSync('dist/client/**/*.map')).toEqual([]);
});

test('HTML policy permits Cloudflare Web Analytics', async ({ request }) => {
  const response = await request.get('/login');
  expect(response.ok()).toBeTruthy();
  expect(response.headers()['content-type']).toContain('text/html');
  const directives = response.headers()['content-security-policy']?.split(';').map(value => value.trim().split(/\s+/));
  expect(directives).toContainEqual(['base-uri', "'none'"]);
  expect(directives).toContainEqual(['form-action', "'self'"]);
  expect(directives?.find(([name]) => name === 'script-src')).toContain('https://static.cloudflareinsights.com');
  expect(directives?.find(([name]) => name === 'connect-src')).toContain('https://cloudflareinsights.com');
});

test('HTML limits analytics and WebAssembly by route and keeps SPA responses private', async ({ request }) => {
  for (const path of ['/LOGIN', '/AUTHORIZE', '/APP/ACCOUNT/SECURITY', '/login', '/login/email/', '/register', '/authorize', '/integration/authorize',
    '/account/restore', '/email-change/verify', '/app/account/security', '/app/account/security/']) {
    const response = await request.get(path);
    if (path === '/AUTHORIZE') {
      expect(response.headers()['reporting-endpoints']).toBeUndefined();
      expect(response.headers()['report-to']).toBeUndefined();
    }
    const policy = response.headers()['content-security-policy'];
    expect(policy, path).toContain("script-src 'self'");
    expect(policy, path).not.toMatch(/google|wasm-unsafe-eval/);
  }
  const home = await request.get('/');
  expect(home.headers()['cf-cache-status']).toBeUndefined();
  expect(home.headers()['cloudflare-cdn-cache-control']).toBe('no-store');
  expect(home.headers()['content-security-policy']).toContain('www.googletagmanager.com');
  expect(home.headers()['content-security-policy']).not.toContain('wasm-unsafe-eval');
  const profile = await request.get('/app/account/profile');
  expect(profile.headers()['content-security-policy']).toContain("'wasm-unsafe-eval'");
});

test('uppercase login skips Google tracking', async ({ page }) => {
  await page.goto('/LOGIN');
  await expect(page.getByRole('button', { name: 'パスキーでログイン', exact: true })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'gtag'))).toBeUndefined();
  await expect(page.locator('script[src*="googletagmanager.com"]')).toHaveCount(0);
});

test('profile gets a Wasm-capable document from security and authenticated login', async ({ page, account }) => {
  expect(account.circleId).toBeTruthy();
  await page.goto('/APP/ACCOUNT/SECURITY');
  await expect(page.getByRole('heading', { name: 'ログインとセキュリティ', exact: true })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'gtag'))).toBeUndefined();
  await expect(page.locator('script[src*="googletagmanager.com"]')).toHaveCount(0);

  for (const source of ['/app/account/security', '/login?next=/app/account/profile']) {
    await page.goto(source);
    if (source === '/app/account/security') {
      await page.locator('.sidebar a[href^="/app/account/profile"]').first().click();
    }
    await expect(page.locator('#default-home-service')).toBeVisible();
    expect(await page.evaluate(async () => {
      const violations: string[] = [];
      document.addEventListener('securitypolicyviolation', event => {
        if (event.blockedURI === 'wasm-eval') violations.push(event.blockedURI);
      });
      await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
      await new Promise(resolve => requestAnimationFrame(resolve));
      return violations;
    }), source).toEqual([]);
  }
});

test('SPA navigation pauses Google tracking on sensitive paths and resumes on public pages', async ({ page }) => {
  await page.goto('/');
  const counts = await page.evaluate(() => {
    const layer: IArguments[] = Reflect.get(window, 'dataLayer');
    const before = layer.length;
    history.pushState({}, '', '/login/email/');
    const sensitive = layer.length;
    history.replaceState({}, '', '/li1');
    return { before, sensitive, after: layer.length };
  });
  expect(counts.sensitive).toBe(counts.before);
  expect(counts.after).toBeGreaterThan(counts.before);
});

test('OAuth preflight only advertises POST and OPTIONS', async ({ request }) => {
  for (const path of ['/oauth/token', '/oauth/register']) {
    const response = await request.fetch(path, { method: 'OPTIONS', headers: { Origin: 'https://example.com' } });
    expect(response.headers()['access-control-allow-methods']).toBe('POST, OPTIONS');
    expect(response.headers().vary).toMatch(/\borigin\b/i);
  }
});

test('MCP preflight varies by origin while public metadata is shared', async ({ request }) => {
  const headers = { Origin: 'https://example.com' };
  const preflight = await request.fetch('/mcp', { method: 'OPTIONS', headers });
  expect(preflight.ok()).toBeTruthy();
  expect(preflight.headers()['access-control-allow-origin']).toBe(headers.Origin);
  expect((preflight.headers().vary ?? '').toLowerCase().split(',').map(v => v.trim()).filter(v => v === 'origin')).toHaveLength(1);
  for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const response = await request.get(path, { headers });
    expect(response.ok()).toBeTruthy();
    expect(response.headers()['access-control-allow-origin']).toBe('*');
    expect(response.headers()['cross-origin-resource-policy']).toBe('cross-origin');
    expect(response.headers().vary ?? '').not.toMatch(/\borigin\b/i);
  }
});
