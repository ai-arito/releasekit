import { randomUUID } from 'node:crypto';
import { expect, openTestDatabase, test } from './support/fixtures';

test('Clip compares releases and filters the hourly total by environment', async ({ page, account }, info) => {
  const { workId, circleId } = account;
  const db = openTestDatabase('error_issues');
  const now = Date.now();
  try {
    const release = db.prepare(`INSERT INTO releases
      (id,project_id,circle_id,version,environment,sessions_total,sessions_crashed,first_seen_at,last_seen_at)
      VALUES(?,?,?,?,?,100,2,?,?)`);
    const issue = db.prepare(`INSERT INTO error_issues
      (id,circle_id,project_id,fingerprint,engine,status,error_name,message,title,occurrence_count,
       first_seen_at,last_seen_at,created_at,updated_at,environment,latest_version,regressed_at)
      VALUES(?,?,?,?,'web','open','Error','Load failed','Load failed',?,?,?,?,?,?,?,?)`);
    const bucket = db.prepare('INSERT INTO issue_hourly_buckets(project_id,issue_id,bucket_hour,occurrence_count) VALUES(?,?,?,?)');
    for (const [environment, version, count] of [
      ['production', '2.0', 3], ['production', '1.0', 9], ['staging', '3.0', 5],
    ] as const) {
      const id = randomUUID();
      release.run(randomUUID(), workId, circleId, version, environment, now - 1000, now - count);
      issue.run(id, circleId, workId, randomUUID(), count, now, now, now, now, environment, version, now);
      bucket.run(workId, id, Math.floor(now / 3600000) * 3600000, count);
    }
  } finally { db.close(); }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app/clip/projects/' + workId + '/issues');
  const trend = page.locator('.clip-release-bar__spark .clip-num');
  await expect(trend).toHaveText('17件');
  await page.getByRole('button', { name: 'バージョン比較（3件）' }).click();
  const rows = page.locator('.clip-comparison li');
  await expect(rows).toHaveCount(3);
  const env = page.getByLabel('環境', { exact: true });
  await env.selectOption('staging');
  await expect(trend).toHaveText('5件');
  await expect(page.locator('.clip-release-bar__lead')).toContainText('v3.0');
  await expect(page.getByRole('button', { name: /バージョン比較/ })).toHaveCount(0);
  await env.selectOption('production');
  await expect(trend).toHaveText('12件');
  await expect(rows).toHaveCount(2);
  await expect(page.locator('.clip-release-bar__lead')).toContainText('v2.0');
  await expect(rows.locator('button')).toHaveText(['v2.0', 'v1.0']);
  await expect(rows.first().locator('dd')).toHaveText(['98.0%', '100', '2', '1', '1']);
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(rows.last()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: info.outputPath('clip-' + width + '.png') });
  }
  await rows.last().locator('button').click();
  await expect(page).toHaveURL(/[?&]ver=1\.0(?:&|$)/);
  const empty = await page.request.get('/api/v1/clip/projects/' + workId + '/releases?environment=preview');
  const { data } = await empty.json();
  expect(data.releases).toEqual([]);
  expect(data.hourlyTrend).toHaveLength(24);
  expect(data.hourlyTrend.every((point: { occurrences: number }) => point.occurrences === 0)).toBe(true);
});

test('Link copies the edited destination and restores the QR tab', async ({ page, account }, info) => {
  const db = openTestDatabase('links');
  try {
    db.prepare(`INSERT INTO links(id,code,circle_id,work_id,destination_url,memo,created_by_user_id,created_at,updated_at)
      VALUES(?,?,?,?,?,'公式サイト','fixture',?,?)`).run(randomUUID(), randomUUID().slice(0, 7),
        account.circleId, account.workId, 'https://example.com/site', Date.now(), Date.now());
  } finally { db.close(); }
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app/links?circle=' + account.circleId);
  const inspector = page.locator('.link-inspector');
  const field = inspector.getByLabel('リンク先 URL', { exact: true });
  const copy = inspector.getByRole('button', { name: 'リンク先 URL をコピー' });
  await field.fill('');
  await expect(copy).toBeDisabled();
  await field.fill('https://example.com/new');
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('https://example.com/new');
  await field.fill('https://example.com/site');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({ path: info.outputPath('link-1440.png') });
  const qr = inspector.getByRole('radio', { name: 'QR', exact: true });
  await qr.click();
  await expect(qr).toBeChecked();
  await page.reload();
  await expect(qr).toBeChecked();
});

test('Banner copies the preview destination and restores its language', async ({ page, account }, info) => {
  const { workId, circleId } = account;
  const headers = { Origin: new URL(page.url()).origin };
  const languages = await page.request.put(`/api/v1/circles/${circleId}/works/${workId}/languages`, {
    headers, data: { primaryLocale: 'ja', locales: ['ja', 'en'] },
  });
  expect(languages.ok()).toBeTruthy();
  const buffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const created = await page.request.post('/api/v1/banner/banners', {
    headers, multipart: {
      workId, name: '日英バナー', priority: '100',
      variants: JSON.stringify(['ja', 'en'].map(locale => ({
        locale, useDefaultContent: false, destinationUrl: 'https://example.com/' + locale,
      }))),
      'media:ja': { name: 'ja.png', mimeType: 'image/png', buffer },
      'media:en': { name: 'en.png', mimeType: 'image/png', buffer },
    },
  });
  expect(created.status()).toBe(201);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/banners?circle=${circleId}&work=${workId}`);
  const inspector = page.locator('.banner-inspector');
  const en = inspector.getByRole('radio', { name: 'EN', exact: true });
  await en.click();
  await inspector.getByRole('button', { name: '遷移先 URL をコピー' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('https://example.com/en');
  await page.reload();
  await expect(en).toBeChecked();
  await expect(inspector.locator('.banner-inspector__dest a')).toHaveAttribute('href', 'https://example.com/en');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({ path: info.outputPath('banner-1440.png') });
});
