import { randomUUID } from 'node:crypto';
import { expect, test, openTestDatabase, seedWorkPages } from './support/fixtures';

test('account integrated /app/links supports SPA navigation, link CRUD, CSV export, and /docs/links/embed-guide', async ({ page, account }) => {
  expect(account.circleId).toBeTruthy();
  expect(account.workId).toBeTruthy();

  await page.setViewportSize({ width: 1440, height: 900 });
  const linksTab = page.locator('.sidebar a[href^="/app/links"]').first();
  await expect(linksTab).toBeVisible();
  await linksTab.click();

  await expect(page).toHaveURL(/\/app\/links/);
  await expect(page.getByRole('button', { name: 'リンクを作成' }).first()).toBeVisible();

  // Create a link
  await page.getByRole('button', { name: 'リンクを作成' }).first().click();
  const createDialog = page.getByRole('dialog');
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel(/リンク先 URL/).fill('https://example.com/e2e-li1-target');
  await createDialog.getByLabel(/メモ/).fill('E2E 統合リンク');

  const createRes = page.waitForResponse(
    (response) => response.url().includes('/api/v1/li1/links') && response.request().method() === 'POST',
  );
  await createDialog.getByRole('button', { name: '作成', exact: true }).click();
  expect((await createRes).status()).toBe(201);
  await expect(createDialog).toHaveCount(0);

  // Verify created link appears in list and 2-pane inspector opens with white-frame QR preview
  const row = page.locator('.link-row').filter({ hasText: 'E2E 統合リンク' });
  await expect(row).toBeVisible();
  await expect(row).toContainText('example.com/e2e-li1-target');
  const inspector = page.locator('.link-inspector');
  await expect(inspector).toBeVisible();
  const qr = inspector.locator('img.qr-code__image');
  await expect(qr).toBeVisible();
  await expect(qr).toHaveAccessibleName(/ の QR コード$/);
  await expect(qr).toHaveAttribute('src', /^blob:/);
  const size = await qr.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return { width: image.clientWidth, height: image.clientHeight };
  });
  expect(size.width).toBeGreaterThan(0);
  expect(size.width).toBeLessThanOrEqual(240);
  expect(size.height).toBe(size.width);
  for (const extension of ['svg', 'png']) {
    const download = page.waitForEvent('download');
    await inspector.getByRole('button', { name: new RegExp('^' + extension, 'i') }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(new RegExp('[.]' + extension + '$'));
    expect(await file.failure()).toBeNull();
  }

  // Switch inspector to inline Edit tab and update destination URL without a modal
  await inspector.getByRole('radio', { name: '編集', exact: true }).click();
  await inspector.getByLabel('リンク先 URL', { exact: true }).fill('https://example.com/e2e-li1-updated');
  const patchRes = page.waitForResponse(
    (response) => response.url().includes('/api/v1/li1/links/') && response.request().method() === 'PATCH',
  );
  await inspector.getByRole('button', { name: '保存', exact: true }).click();
  expect((await patchRes).status()).toBe(200);
  await expect(row).toContainText('example.com/e2e-li1-updated');
  await expect(row.getByRole('button', { name: '元に戻す' })).toBeVisible();

  // Create a link without memo and verify "メモなし" placeholder never appears
  await page.getByRole('button', { name: 'リンクを作成' }).first().click();
  const noMemoDialog = page.getByRole('dialog');
  await noMemoDialog.getByLabel(/リンク先 URL/).fill('https://example.com/no-memo-link');
  await noMemoDialog.getByRole('button', { name: '作成', exact: true }).click();
  await expect(noMemoDialog).toHaveCount(0);
  await expect(page.locator('.link-row').filter({ hasText: 'example.com/no-memo-link' })).toBeVisible();
  await expect(page.getByText('メモなし')).toHaveCount(0);

  // Verify CSV export endpoint works
  const csvRes = await page.request.get(`/api/v1/li1/links/export?circleId=${encodeURIComponent(account.circleId)}`);
  expect(csvRes.status()).toBe(200);
  expect(csvRes.headers()['content-type']).toContain('text/csv');
  expect(await csvRes.text()).toContain('https://example.com/e2e-li1-updated');

  // Verify embed guide route renders cleanly
  await page.goto('/docs/links/embed-guide');
  await expect(page.getByRole('heading', { name: 'リンクの使い方・埋め込みガイド' })).toBeVisible();
});

test('links preserve ordering across pages, search all works and persist the filtered work', async ({ page, account }) => {
  const { circleId } = account;
  const { works, otherId } = seedWorkPages(circleId);
  const db = openTestDatabase('links');
  const rows = works.slice(0, -1).map((work, index) => ({
    id: randomUUID(), work, created: index, updated: 500 - index, memo: 'Memo' + ((index + 61) % 216 + 100),
  }));
  try {
    db.exec('BEGIN');
    const insert = db.prepare(`INSERT INTO links(id,code,circle_id,work_id,destination_url,memo,created_by_user_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    const prefix = randomUUID().slice(0, 4);
    for (const row of rows) {
      insert.run(row.id, prefix + String(row.created).padStart(3, '0'), circleId, row.work.id,
        'https://example.com/' + row.id, row.memo, 'fixture', row.created, row.updated);
    }
    insert.run(randomUUID(), prefix + '999', otherId, null, 'https://example.com/other', 'Other circle', 'fixture', 1, 1);
    db.exec('COMMIT');
  } finally {
    db.close();
  }

  const endpoint = '/api/v1/li1/links?circleId=' + circleId;
  const orders = {
    created: [...rows].reverse(),
    updated: rows,
    memo: [...rows].sort((a, b) => a.memo.localeCompare(b.memo)),
    work: [...rows].sort((a, b) => a.work.name.localeCompare(b.work.name, 'ja')),
  };
  for (const [sort, expected] of Object.entries(orders)) {
    for (const offset of [0, 100, 200]) {
      const response = await page.request.get(endpoint + '&sort=' + sort + '&offset=' + offset);
      expect(response.status()).toBe(200);
      const { data } = await response.json();
      expect(data.total).toBe(rows.length);
      expect(data.hasNext).toBe(offset + 100 < rows.length);
      expect(data.links.map((link: { id: string }) => link.id)).toEqual(expected.slice(offset, offset + 100).map(row => row.id));
    }
  }
  const search = await page.request.get(endpoint + '&q=work315');
  expect((await search.json()).data.links).toMatchObject([{ work: { name: 'Work315' } }]);

  await page.goto('/app/links?circle=' + circleId);
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: '作品で絞り込む' }).click();
  await dialog.getByRole('button', { name: '次の作品' }).click();
  await dialog.getByRole('button', { name: '次の作品' }).click();
  await expect(dialog.getByText('201〜218 / 218件')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '次の作品' })).toBeDisabled();
  await dialog.getByLabel('作品名で検索').fill('work316');
  await dialog.getByText('Work316', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'この作品のリンクはまだありません' })).toBeVisible();
  await page.getByRole('button', { name: 'リンクを作成' }).first().click();
  await expect(dialog.getByText('Work316', { exact: true }).first()).toBeVisible();
  await dialog.getByLabel(/リンク先 URL/).fill('https://example.com/selected-work');
  const written = page.waitForResponse(r => r.url().endsWith('/api/v1/li1/links') && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: '作成', exact: true }).click();
  expect((await written).status()).toBe(201);
  await page.reload();
  await expect(page.locator('.link-row').filter({ hasText: 'example.com/selected-work' })).toBeVisible();
  const csv = await page.request.get('/api/v1/li1/links/export?circleId=' + circleId);
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toMatch(/selected-work,.*?,Work316,/);
  expect(text).not.toContain('Other circle');

  await page.getByRole('button', { name: /^作業対象を切り替える/ }).click();
  await page.locator('.wsp__col[aria-label="サークル"]').getByRole('button', { name: /切替先サークル/ }).click();
  await page.locator('.wsp__col[aria-label="作品"]').getByRole('button', { name: 'サークル全体', exact: true }).click();
  await expect(page.locator('.link-row')).toHaveCount(1);
  await expect(page.locator('.link-row')).toContainText('Other circle');
  await page.getByRole('button', { name: '作品で絞り込む' }).click();
  await expect(dialog.getByLabel('作品名で検索')).toHaveValue('');
  await expect(dialog.getByText('1〜100 / 105件')).toBeVisible();
  await dialog.getByLabel('作品名で検索').fill('Other204');
  await expect(dialog.getByText('Other204', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Work316', { exact: true })).toHaveCount(0);
});

function seedLinks(circleIds: string[]) {
  const db = openTestDatabase('links');
  try {
    const insert = db.prepare(`INSERT INTO links(id,code,circle_id,destination_url,memo,created_by_user_id,created_at,updated_at)
      VALUES(?,?,?,?,?,'fixture',?,?)`);
    const now = Date.now();
    return circleIds.map((circleId, index) => {
      const id = randomUUID();
      insert.run(id, id.slice(0, 7), circleId, 'https://example.com/news/' + (index + 1), 'お知らせ ' + (index + 1), now - index, now - index);
      return id;
    });
  } finally {
    db.close();
  }
}

const bulkEndpoint = '/api/v1/li1/links/bulk';

test('Links range selection, pause, resume, work assignment and confirmed deletion', async ({ page, account }, testInfo) => {
  const ids = seedLinks(Array.from({ length: 4 }, () => account.circleId));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/app/links?circle=' + account.circleId);
  const rows = page.locator('.link-row');
  const checks = rows.getByRole('checkbox');
  const all = page.getByRole('checkbox', { name: 'すべて選択' });
  const bar = page.locator('.links-bulk-bar');
  const dialog = page.getByRole('dialog');
  const selectRange = async () => {
    await checks.first().click();
    await checks.nth(2).click({ modifiers: ['Shift'] });
    await expect(bar).toContainText('3件選択');
    await expect(checks.nth(1)).toBeChecked();
    await expect(checks.last()).not.toBeChecked();
  };
  const submit = async (name: string, panel = bar) => {
    const response = page.waitForResponse(r => r.url().endsWith(bulkEndpoint));
    await panel.getByRole('button', { name, exact: true }).click();
    expect((await response).status()).toBe(200);
    await expect(bar).toHaveCount(0);
  };
  await expect(rows).toHaveCount(4);
  await all.check();
  await expect(bar).toContainText('4件選択');
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await selectRange();
  await page.screenshot({ path: process.env.LINKS_BULK_SCREENSHOT ?? testInfo.outputPath('03-links-bulk-actions.png') });
  await submit('一時停止');
  await expect(page.locator('.link-row[data-link-status="paused"]')).toHaveCount(3);
  await selectRange();
  await submit('再開');
  await expect(page.locator('.link-row[data-link-status="active"]')).toHaveCount(4);
  await selectRange();
  await bar.getByText('作品を変更').click();
  await dialog.locator('select').selectOption(account.workId);
  await submit('適用', dialog);
  await page.reload();
  await expect(rows.locator('.work-chip')).toHaveText(['UI 検証作品', 'UI 検証作品', 'UI 検証作品']);
  await selectRange();
  await bar.getByText('削除').click();
  const confirmation = page.getByRole('alertdialog');
  await confirmation.getByText('キャンセル').click();
  await expect(rows).toHaveCount(4);
  await bar.getByText('削除').click();
  await submit('削除', confirmation);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('お知らせ 4');
  await expect(page.locator('.link-inspector__fixed')).toContainText(ids[3]!.slice(0, 7));
  await page.reload();
  await expect(rows).toHaveCount(1);
});

test('Links bulk validates actions and isolates circles even for an owner of both', async ({ page, account }) => {
  const { circleId } = account;
  const { otherId } = seedWorkPages(circleId);
  const [own, foreign, stopped, issued] = seedLinks([circleId, otherId, circleId, circleId]);
  if (!own || !foreign || !stopped || !issued) throw new Error('リンクの準備に失敗しました。');
  const post = (data: object) => page.request.post(bulkEndpoint, {
    headers: { Origin: new URL(page.url()).origin }, data: { circleId, ...data },
  });
  for (const linkIds of [[], ['invalid'], Array.from({ length: 51 }, () => randomUUID())]) {
    expect((await post({ action: 'pause', linkIds })).status()).toBe(422);
  }
  const local = { linkIds: [own] };
  expect((await post({ ...local, action: 'pause', workId: null })).status()).toBe(422);
  const users = openTestDatabase('users');
  try {
    const workId = users.prepare('SELECT id FROM works WHERE circle_id=? LIMIT 1').get(otherId)?.id;
    expect(typeof workId).toBe('string');
    expect((await post({ ...local, action: 'set_work', workId })).status()).toBe(422);
  } finally {
    users.close();
  }
  const linkIds = [own, foreign, own];
  const paused = await post({ action: 'pause', linkIds });
  expect((await paused.json()).data).toMatchObject({ updatedLinks: [{ id: own, paused: true }], skippedIds: [foreign] });
  const db = openTestDatabase('links');
  try {
    const foreignRow = db.prepare('SELECT paused_at,work_id FROM links WHERE id=?');
    expect(foreignRow.get(foreign)).toMatchObject({ paused_at: null, work_id: null });
    db.prepare("INSERT INTO link_suspensions VALUES(?, 'test', ?)").run(stopped.slice(0, 7), Date.now());
    db.prepare("UPDATE links SET source='banner' WHERE id=?").run(issued);
    const deleted = await post({ action: 'delete', linkIds: [...linkIds, stopped, issued] });
    expect((await deleted.json()).data).toMatchObject({ deletedIds: [own], skippedIds: [foreign, stopped, issued] });
    expect(foreignRow.get(stopped)).toBeTruthy();
    expect(foreignRow.get(issued)).toBeTruthy();
    expect(foreignRow.get(foreign)).toMatchObject({ paused_at: null, work_id: null });
    expect(db.prepare('SELECT action FROM link_audit WHERE link_id=? ORDER BY created_at').all(own))
      .toEqual([{ action: 'pause' }, { action: 'delete' }]);
  } finally {
    db.close();
  }
});

test('Links keeps the first 50 changes and rolls back the failed batch on mobile', async ({ page, account }) => {
  seedLinks(Array.from({ length: 51 }, () => account.circleId));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app/links?circle=' + account.circleId);
  const paused = page.locator('.link-row[data-link-status="paused"]');
  let requests = 0;
  await page.route('**' + bulkEndpoint, async route => {
    if (++requests === 1) return route.continue();
    await expect(paused).toHaveCount(51);
    await route.fulfill({ status: 500, json: { error: { message: '一括処理テストエラー' } } });
  });
  await page.getByRole('checkbox', { name: 'すべて選択' }).check();
  await page.locator('.links-bulk-bar').getByText('一時停止').click();
  await expect(page.getByText(/一括処理テストエラー/).first()).toBeVisible();
  await expect(paused).toHaveCount(50);
  await page.reload();
  await expect(paused).toHaveCount(50);
});
