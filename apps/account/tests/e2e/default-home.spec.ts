import { expect, openTestDatabase, test } from './support/fixtures';

test('default home persists and respects explicit destinations and overview navigation', async ({ page, account }) => {
  const profile = '/api/v1/account/me';
  const home = async () => (await (await page.request.get(profile)).json()).data.user.defaultHomeService;
  expect(await home()).toBe('account');
  const invalid = await page.request.patch(profile, {
    headers: { Origin: new URL(page.url()).origin }, data: { defaultHomeService: 'https://example.com' },
  });
  expect(invalid.status()).toBe(422);

  await page.goto('/app/account/profile');
  const select = page.locator('#default-home-service');
  await select.click();
  await page.getByRole('option', { name: 'リンク', exact: true }).click();
  await expect(page.getByText('ログイン時に開く画面を保存しました。')).toBeVisible();
  await page.reload();
  await expect(select).toContainText('リンク');
  expect(await home()).toBe('li1');

  for (const path of ['/app', '/login', '/register']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/app\/links(?:\?|$)/);
  }
  await page.goto('/login?next=/app');
  await expect(page).toHaveURL('/app?from=account');
  await page.reload();
  await expect(page).toHaveURL('/app?from=account');
  await expect(page.getByRole('heading', { name: '概要', exact: true })).toBeVisible();
  await page.goto('/login?next=/app/changelogs');
  await expect(page).toHaveURL(/\/app\/changelogs(?:\?|$)/);
  const overview = page.getByRole('heading', { name: '概要', exact: true });
  await page.locator('.navpanel__top a.brand').click();
  await expect(overview).toBeVisible();
  await page.goto('/app/links?circle=' + account.circleId);
  await page.locator('.sidebar a[href^="/app/circles/"]').first().click();
  await expect(page).toHaveURL(new RegExp('/app/circles/' + account.circleId + '(?:\\?|$)'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app/links');
  await page.locator('.mhead__brand a.brand').click();
  await expect(overview).toBeVisible();

  await page.goto('/docs/ai-search');
  await page.getByRole('link', { name: '概要へ戻る' }).click();
  await expect(page).toHaveURL('/app?from=account');
  await expect(overview).toBeVisible();

  const logout = await page.request.post('/api/v1/auth/logout', {
    headers: { Origin: new URL(page.url()).origin }, data: { scope: 'local' },
  });
  expect(logout.ok()).toBeTruthy();
  await page.goto('/app');
  await expect(page).toHaveURL('/login');
  const verified = page.waitForResponse(response => response.url().endsWith('/auth/passkey/login/verify'));
  await page.getByRole('button', { name: /^パスキーでログイン/ }).click();
  expect((await (await verified).json()).data.redirectTo).toBe('/app/links');
  await expect(page).toHaveURL(/\/app\/links(?:\?|$)/);

  const db = openTestDatabase('users');
  try {
    db.prepare("UPDATE works SET status='deleted' WHERE id=?").run(account.workId);
  } finally {
    db.close();
  }
  await page.goto('/app/changelogs?circle=' + account.circleId);
  await page.getByRole('link', { name: 'アカウントで作品を作成' }).click();
  await expect(overview).toBeVisible();
  expect(new URL(page.url()).searchParams.get('from')).toBe('account');
});
