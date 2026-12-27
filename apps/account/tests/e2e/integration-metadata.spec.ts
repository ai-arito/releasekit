import { randomBytes, randomUUID } from 'node:crypto';
import { sha256Base64Url } from './support/account-worker';
import { expect, openTestDatabase, test } from './support/fixtures';

test('API 連携の作成者と最終利用を一覧・詳細に表示し、5 分間は再記録しない', async ({ page, account }, info) => {
  const { circleId } = account;
  const clients = '/api/v1/integrations/circles/' + circleId + '/clients';
  await page.goto('/app/circles/' + circleId + '/integrations');
  await page.getByRole('button', { name: '連携を作成' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[name=name]').fill('作品カタログ');
  const created = page.waitForResponse(r => r.url().endsWith(clients) && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: '作成', exact: true }).click();
  const { data: { id } } = await (await created).json();
  const row = page.locator('button.row').filter({ hasText: '作品カタログ' });
  await expect(row).toBeVisible();
  await page.reload();
  for (const panel of [row, dialog]) {
    if (panel === dialog) await row.click();
    await expect(panel).toContainText('UI 検証ユーザー');
    await expect(panel).not.toContainText('元メンバー');
    await expect(panel).toContainText('未使用');
  }
  await page.keyboard.press('Escape');

  const db = openTestDatabase('users');
  try {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    db.prepare('INSERT INTO circle_integration_tokens(token_hash,integration_id,created_at,expires_at) VALUES(?,?,?,?)')
      .run(sha256Base64Url(token), id, now, now + 600_000);
    const call = async () => {
      const response = await page.request.post('/integration/v1/tools/call', {
        headers: { Authorization: 'Bearer ' + token }, data: { name: 'list_circles', input: {} },
      });
      expect(response.status()).toBe(200);
    };
    const used = () => db.prepare('SELECT last_used_at FROM circle_integrations WHERE id=?').get(id)?.last_used_at;
    expect(used()).toBeNull();
    await call();
    await expect.poll(used).toBeGreaterThanOrEqual(now);
    const first = Number(used());
    await call();
    await page.reload();
    await expect(row).toContainText('たった今');
    expect(used()).toBe(first);
    db.prepare('UPDATE circle_integrations SET last_used_at=? WHERE id=?').run(now - 300_000, id);
    await call();
    await expect.poll(used).toBeGreaterThan(first);

    const creator = randomUUID();
    const email = creator + '@example.com';
    db.prepare(`INSERT INTO users(id,email,email_verified_at,display_name,status,webauthn_user_id,created_at,updated_at)
      VALUES(?,?,?,'制作担当','active',?,?,?)`).run(creator, email, now, creator, now, now);
    db.prepare("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'member',?)").run(circleId, creator, now);
    db.prepare('UPDATE circle_integrations SET created_by=? WHERE id=?').run(creator, id);
    db.prepare('DELETE FROM circle_members WHERE circle_id=? AND user_id=?').run(circleId, creator);
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await page.reload();
      for (const panel of [row, dialog]) {
        if (panel === dialog) await row.click();
        await expect(panel).toContainText('制作担当');
        await expect(panel).toContainText('元メンバー');
        await expect(panel).not.toContainText(email);
        await expect(panel.locator('time')).toHaveText('たった今');
        await expect(panel.locator('time')).toHaveAttribute('datetime', new Date(Number(used())).toISOString());
        expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
        await page.screenshot({ path: info.outputPath(`issue-137-${panel === row ? 'list' : 'detail'}-${width}.png`) });
      }
      await page.keyboard.press('Escape');
    }
    const list = async () => (await page.request.get(clients)).json();
    db.prepare("UPDATE users SET display_name='' WHERE id=?").run(creator);
    expect((await list()).data[0].createdBy).toEqual({ id: creator, displayName: 'ユーザー', isFormerMember: true });
    db.prepare("UPDATE users SET status='deleted',display_name=email WHERE id=?").run(creator);
    expect((await list()).data[0].createdBy.displayName).toBe('削除済みユーザー');
  } finally {
    db.close();
  }
});
