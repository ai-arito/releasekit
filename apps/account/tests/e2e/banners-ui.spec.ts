import { randomUUID } from 'node:crypto';
import { expect, test, openTestDatabase, seedWorkPages } from './support/fixtures';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('account integrated /app/banners supports SPA navigation, banner create with R2 upload, preview, pause, and delete', async ({ page, account }) => {
  expect(account.circleId).toBeTruthy();
  expect(account.workId).toBeTruthy();

  await page.setViewportSize({ width: 1440, height: 900 });
  const bannerTab = page.locator('.sidebar a[href^="/app/banners"]').first();
  await expect(bannerTab).toBeVisible();
  await bannerTab.click();

  await expect(page).toHaveURL(/\/app\/banners/);
  await expect(page.getByRole('heading', { name: 'サークル共通', exact: true })).toBeVisible();

  // Switch from circle-wide scope to work scope
  await page.getByRole('radio', { name: '作品', exact: true }).click();
  await expect(page.getByRole('radio', { name: '作品', exact: true })).toBeChecked();

  // Open add banner dialog
  await page.getByRole('button', { name: 'バナーを追加' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  // Fill management name, destination URL, and upload PNG file
  const undo = dialog.getByRole('button', { name: '元に戻す' });
  const redo = dialog.getByRole('button', { name: 'やり直す' });
  const name = dialog.getByLabel('管理名');
  await expect(undo).toBeDisabled();
  await name.pressSequentially('E2E');
  await undo.click();
  await expect(name).toHaveValue('');
  await expect(undo).toBeDisabled();
  await name.press('ControlOrMeta+Shift+z');
  await expect(name).toHaveValue('E2E');
  await name.fill('E2E 統合バナー');
  await dialog.getByLabel(/リンク先 URL/).fill('https://example.com/e2e-banner');
  const upload = dialog.locator('input[type="file"]').first();
  const image = { name: 'e2e.png', mimeType: 'image/png', buffer: TINY_PNG };
  await upload.setInputFiles(image);
  await expect(upload).toHaveValue('');
  await expect(dialog.getByText('e2e.png')).toBeVisible();
  await name.press('ControlOrMeta+z');
  await expect(dialog.getByText('e2e.png')).toHaveCount(0);
  await upload.setInputFiles(image);
  await expect(redo).toBeDisabled();
  await expect(dialog.getByText('e2e.png')).toBeVisible();

  const createResponse = page.waitForResponse(
    (response) => response.url().includes('/api/v1/banner/banners') && response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: '追加', exact: true }).click();
  expect((await createResponse).status()).toBe(201);
  await expect(dialog).toHaveCount(0);

  // Banner appears in grid and preview image loads from /api/v1/banner/banners/:id/media/ja
  const card = page.locator('.banner-card').filter({ hasText: 'E2E 統合バナー' });
  await expect(card).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const add = page.locator('.page-head__actions .btn--primary');
  await expect(add).toBeVisible();
  expect(await add.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  const previewImg = card.locator('img').first();
  await expect(previewImg).toHaveAttribute('src', /\/api\/v1\/banner\/banners\/.+\/media\/ja\?v=/);
  const previewSrc = await previewImg.getAttribute('src');
  expect(previewSrc).toBeTruthy();
  const previewRes = await page.request.get(previewSrc!);
  expect(previewRes.status()).toBe(200);
  expect(previewRes.headers()['content-type']).toBe('image/png');

  // Verify exception-only card labels on 1-locale active banner & 2-pane inspector
  await expect(card.locator('.banner-card__state')).toHaveCount(0);
  await expect(card.locator('.locale-chips')).toHaveCount(0);
  await expect(card.locator('.banner-card__priority')).toHaveCount(0);
  await expect(card.getByText('期間指定なし')).toHaveCount(0);
  const inspector = page.locator('.banner-inspector');
  await expect(inspector).toBeVisible();
  await expect(page.getByLabel('表示言語')).toHaveCount(0);
  const missing = page.getByRole('button', { name: /未翻訳あり/ });
  await expect(missing).toHaveCount(0);

  // Add English locale in-place via WorkLocalesModal without leaving /app/banners
  await page.getByRole('button', { name: '対応言語を設定' }).click();
  const localesDialog = page.getByRole('dialog', { name: '対応言語' });
  await expect(localesDialog).toBeVisible();
  await localesDialog.getByRole('button', { name: '言語を追加' }).click();
  await localesDialog.getByRole('checkbox', { name: '英語', exact: true }).check();
  await localesDialog.getByRole('button', { name: '1件を追加' }).click();
  await localesDialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(localesDialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/app\/banners/);

  // Multi-locale work now shows contextual locale switcher and ONLY the missing 'en 未設定' exception chip
  await expect(page.getByLabel('表示言語')).toBeVisible();
  await expect(card.locator('.locale-chip')).toHaveCount(1);
  await expect(card.locator('.locale-chip--missing')).toContainText('en 未設定');

  await expect(missing).toContainText('1');
  const endpoint = '/api/v1/banner/banners';
  const listed = await page.request.get(endpoint + '?workId=' + account.workId);
  expect((await listed.json()).data).toMatchObject([{ name: 'E2E 統合バナー', missingLocales: ['en'] }]);

  const complete = await page.request.post(endpoint, {
    headers: { Origin: new URL(page.url()).origin },
    multipart: {
      workId: account.workId,
      name: '日英バナー',
      priority: '100',
      variants: JSON.stringify(['ja', 'en'].map(locale => ({
        locale, useDefaultContent: false, destinationUrl: 'https://example.com/' + locale,
      }))),
      'media:ja': { name: 'ja.png', mimeType: 'image/png', buffer: TINY_PNG },
      'media:en': { name: 'en.png', mimeType: 'image/png', buffer: TINY_PNG },
    },
  });
  expect(complete.status()).toBe(201);
  expect((await complete.json()).data.missingLocales).toEqual([]);
  await page.reload();
  const cards = page.locator('.banner-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: '日英バナー' }).locator('.locale-chip--missing')).toHaveCount(0);
  const context = new URL(page.url()).searchParams;
  expect(context.get('circle')).toBe(account.circleId);
  expect(context.get('work')).toBe(account.workId);
  expect(context.get('from')).toBe('account');
  await missing.click();
  context.set('untranslated', '1');
  await expect(page).toHaveURL(url => url.searchParams.toString() === context.toString());
  await page.reload();
  await expect(missing).toHaveAttribute('aria-pressed', 'true');
  await expect(cards).toHaveCount(1);
  await page.goBack();
  await expect(missing).toHaveAttribute('aria-pressed', 'false');
  await expect(cards).toHaveCount(2);
  await page.goForward();
  await expect(missing).toHaveAttribute('aria-pressed', 'true');
  await expect(cards).toHaveCount(1);
  await expect(card).toBeVisible();

  await card.getByRole('button', { name: '編集', exact: true }).click();
  await dialog.getByRole('button', { name: '言語を追加', exact: true }).click();
  const linkedSwitch = dialog.getByRole('switch', { name: '日本語と同じ' });
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await linkedSwitch.click();
  await dialog.locator('#banner-content-ja-tab').click();
  await undo.click();
  await expect(linkedSwitch).not.toBeChecked();
  await name.press('ControlOrMeta+z');
  await expect(dialog.locator('#banner-content-en-tab')).toHaveCount(0);
  await expect(undo).toBeDisabled();
  await expect(save).toBeDisabled();
  await redo.click();
  await expect(linkedSwitch).toBeVisible();
  await name.press('Control+y');
  await expect(linkedSwitch).toBeChecked();
  await expect(save).toBeEnabled();
  const linked = page.waitForResponse(r => r.url().includes(endpoint + '/') && r.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  const updated = await linked;
  expect(updated.status()).toBe(200);
  expect((await updated.json()).data).toMatchObject({
    missingLocales: [], variants: expect.arrayContaining([expect.objectContaining({ locale: 'en', useDefaultContent: true })]),
  });
  await expect(dialog).toHaveCount(0);
  await expect(cards).toHaveCount(0);
  await expect(page.getByText('該当するバナーがありません')).toBeVisible();
  await page.getByRole('button', { name: '解除', exact: true }).click();
  await expect(cards).toHaveCount(2);
  await expect(cards.locator('.locale-chip--missing')).toHaveCount(0);

  const filtered = new URL(page.url());
  expect(filtered.searchParams.has('untranslated')).toBe(false);
  filtered.searchParams.set('q', 'E');
  await page.goto(filtered.href);
  await page.getByRole('button', { name: /^絞り込み/ }).click();
  const search = dialog.locator('#banner-search');
  await expect(search).toHaveValue('E');
  await dialog.locator('#banner-state-filter').selectOption('active');
  await expect(page).toHaveURL(url => url.searchParams.get('state') === 'active');
  await search.click();
  await search.press('End');
  await search.pressSequentially('2E');
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(url => url.searchParams.get('q') === 'E2E' && url.searchParams.get('state') === 'active');
  await page.goBack();
  await expect(search).toHaveValue('E');
  await expect(dialog.locator('#banner-state-filter')).toHaveValue('all');
  await dialog.getByRole('button', { name: '解除' }).click();
  await dialog.getByRole('button', { name: '表示', exact: true }).click();
  await expect(cards).toHaveCount(2);

  // Toggle scope to circle-wide and back to work
  await page.getByRole('radio', { name: 'サークル共通', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'サークル共通', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: '作品', exact: true }).click();
  await expect(card).toBeVisible();

  // Pause banner
  const pauseRes = page.waitForResponse(
    (response) => response.url().includes('/api/v1/banner/banners/') && response.request().method() === 'PATCH',
  );
  await card.getByRole('button', { name: '一時停止', exact: true }).click();
  expect((await pauseRes).status()).toBe(200);
  await expect(card.getByRole('button', { name: '再開', exact: true })).toBeVisible();

  // Delete banner
  await card.getByRole('button', { name: '削除', exact: true }).click();
  const deleteDialog = page.getByRole('alertdialog');
  await expect(deleteDialog).toBeVisible();
  await deleteDialog.getByLabel('確認のため管理名を入力').fill('E2E 統合バナー');
  const deleteRes = page.waitForResponse(
    (response) => response.url().includes('/api/v1/banner/banners/') && response.request().method() === 'DELETE',
  );
  await deleteDialog.getByRole('button', { name: '削除', exact: true }).click();
  expect((await deleteRes).status()).toBe(200);
  await expect(card).toHaveCount(0);
});

test('work language fence restores Banner after Account rollback and narrows on retry', async ({ page, account }) => {
  const { circleId, workId } = account;
  const update = (locales: string[]) => page.request.put(`/api/v1/circles/${circleId}/works/${workId}/languages`, {
    headers: { Origin: new URL(page.url()).origin },
    data: { primaryLocale: 'ja', locales },
  });
  expect((await update(['ja', 'en'])).ok()).toBeTruthy();
  const source = openTestDatabase('users');
  const banner = openTestDatabase('banners');
  const settings = () => banner.prepare('SELECT locales_json FROM work_language_settings WHERE work_id=?').get(workId);
  try {
    source.exec(`CREATE TRIGGER fail_language_commit BEFORE UPDATE OF enabled_locales_json ON works
      WHEN OLD.id = '${workId}' BEGIN SELECT RAISE(ABORT, 'rollback'); END`);
    const failed = await update(['ja']);
    expect(failed.status()).toBe(503);
    expect((await failed.json()).error.code).toBe('WORK_LANGUAGE_STORAGE_UNAVAILABLE');
    expect(settings()).toEqual({ locales_json: '["ja","en"]' });
    source.exec('DROP TRIGGER fail_language_commit');
    expect((await update(['ja'])).ok()).toBeTruthy();
    expect(settings()).toEqual({ locales_json: '["ja"]' });
  } finally {
    source.exec('DROP TRIGGER IF EXISTS fail_language_commit');
    source.close();
    banner.close();
  }
});

test('banner pages keep translations and reset work search and page when switching circles', async ({ page, account }) => {
  const { circleId } = account;
  const languages = await page.request.put(`/api/v1/circles/${circleId}/works/${account.workId}/languages`, {
    headers: { Origin: new URL(page.url()).origin },
    data: { primaryLocale: 'ja', locales: ['ja', 'en'] },
  });
  expect(languages.ok()).toBeTruthy();
  const { works, otherId } = seedWorkPages(circleId);
  const db = openTestDatabase('banners');
  const now = Date.now();
  const expected: string[] = [];
  try {
    db.exec('BEGIN');
    const note = db.prepare(`INSERT INTO notes(circle_id,scope,target_id,body,created_by_user_id,created_at,updated_at)
      VALUES(?,?,?,?,'fixture',?,?)`);
    note.run(circleId, 'circle', circleId, 'Circle note', now, now);
    note.run(circleId, 'work', works.at(-1)!.id, 'Last work note', now, now);
    const insert = db.prepare(`INSERT INTO banners(id,scope,circle_id,work_id,name,priority,created_by_user_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'fixture',?,?)`);
    const translate = db.prepare(`INSERT INTO banner_variants(banner_id,locale,use_default_content,destination_url,media_key,
      media_type,content_type,file_name,byte_size,created_at,updated_at) VALUES(?,?,0,?,?,'image','image/png','a.png',1,?,?)`);
    for (const [id, prefix] of [[circleId, 'Banner'], [otherId, 'Other']] as const) {
      for (let i = 52; i >= 0; i--) {
        const bannerId = randomUUID();
        insert.run(bannerId, 'circle', id, null, prefix + i, i, now, now);
        if (id === circleId && i === 0) {
          db.prepare('UPDATE banners SET excluded_work_ids_json = ? WHERE id = ?')
            .run(JSON.stringify([works.at(-1)!.id]), bannerId);
          translate.run(bannerId, 'ja', 'https://example.com/circle', bannerId, now, now);
        }
      }
    }
    for (const [index, work] of works.entries()) {
      const id = randomUUID();
      expected.push(id);
      insert.run(id, 'work', circleId, work.id, work.name, 100 + index, now, now);
      for (const locale of ['ja', 'en']) {
        translate.run(id, locale, 'https://example.com/' + work.name + '/' + locale, id + locale, now, now);
      }
    }
    db.prepare("INSERT INTO work_media_guidance(work_id,circle_id,mode,width,height,updated_at) VALUES(?,?,'pixels',640,360,?)")
      .run(works.at(-1)!.id, circleId, now);
    db.exec('COMMIT');
  } finally {
    db.close();
  }

  const bootstrap = page.waitForResponse(r => r.url().endsWith('/api/v1/banner/bootstrap'));
  await page.goto('/app/banners?circle=' + circleId + '&missing=1&from=account');
  const response = await bootstrap;
  expect(response.status()).toBe(200);
  const { data } = await response.json();
  const banners = data.banners.filter((item: { scope: string }) => item.scope === 'work');
  expect(banners.map((item: { id: string }) => item.id)).toEqual(expected);
  for (const [index, work] of works.entries()) {
    expect(banners[index]).toMatchObject({
      work, circle: { id: circleId },
      variants: ['en', 'ja'].map(locale => ({ locale, destinationUrl: 'https://example.com/' + work.name + '/' + locale })),
    });
  }
  expect(data.works.find((work: { id: string }) => work.id === works.at(-1)!.id).mediaGuidance)
    .toMatchObject({ width: 640, height: 360 });

  const notes = '/api/v1/banner/';
  const circleNote = await page.request.get(notes + 'circles/' + circleId + '/note');
  const workNote = await page.request.get(notes + 'works/' + works.at(-1)!.id + '/note');
  expect((await circleNote.json()).data).toEqual({ body: 'Circle note', updatedAt: now });
  expect((await workNote.json()).data).toEqual({ body: 'Last work note', updatedAt: now });
  expect((await page.request.get(notes + 'works/' + randomUUID() + '/note')).status()).toBe(404);

  const cards = page.locator('.banner-card');
  const next = page.getByRole('navigation', { name: 'バナーのページ' }).getByText('次へ');
  await expect(cards).toHaveCount(50);
  await expect(cards.first()).toContainText('Banner0');
  await expect(page.getByText(/null 未設定/)).toHaveCount(0);
  await next.click();
  await expect(cards).toHaveCount(3);
  await expect(cards.last()).toContainText('Banner52');
  const delivery = page.locator('.circle-delivery');
  const rows = delivery.locator('tbody tr');
  const search = delivery.getByLabel('作品名で検索');
  await delivery.locator('summary').click();
  await expect(rows).toHaveCount(100);
  await delivery.getByText('次の作品').click();
  await delivery.getByText('次の作品').click();
  await expect(rows).toHaveCount(18);
  await search.fill('Work316');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Work316');
  await expect(rows).toContainText('配信 0');
  await expect(rows).toContainText('除外 1');
  await expect(rows).toContainText('未設定 52');
  await search.fill('Work');
  await delivery.getByText('次の作品').click();
  await expect(delivery.getByText('101〜200 / 217件')).toBeVisible();

  await page.getByRole('button', { name: /^作業対象を切り替える/ }).click();
  await page.locator('.wsp__col[aria-label="サークル"]').getByRole('button', { name: /切替先サークル/ }).click();
  await page.locator('.wsp__col[aria-label="作品"]').getByRole('button', { name: 'サークル全体', exact: true }).click();
  await expect(cards.first()).toContainText('Other0');
  await expect(cards).toHaveCount(50);
  if (await delivery.getAttribute('open') === null) await delivery.locator('summary').click();
  await expect(search).toHaveValue('');
  await expect(rows).toHaveCount(100);
  await search.fill('Other204');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Other204');
});
