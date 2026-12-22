import { globSync } from 'node:fs';
import { expect, test } from '@playwright/test';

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
  expect(directives?.find(([name]) => name === 'script-src')).toContain('https://static.cloudflareinsights.com');
  expect(directives?.find(([name]) => name === 'connect-src')).toContain('https://cloudflareinsights.com');
});
