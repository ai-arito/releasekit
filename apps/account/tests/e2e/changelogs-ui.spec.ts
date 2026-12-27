import { readFile } from 'node:fs/promises';
import { expect, openTestDatabase, test } from './support/fixtures';

test('changelogs uses the desktop studio, locale chips and multilingual share images', async ({ page, browser, account }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/changelogs?circle=${account.circleId}&work=${account.workId}&from=account`);

  await expect(page.locator('.dashboard-content > .public-url-panel')).toHaveCount(0);

  await page.getByRole('button', { name: '最初の更新履歴を追加' }).click();
  const studioPane = page.locator('.chg-studio__pane');
  await expect(studioPane).toBeVisible();
  await expect(page.locator('.locale-single-badge')).toHaveCount(0);
  await expect(studioPane.getByRole('button', { name: '対応言語を追加' })).toBeVisible();

  const undo = studioPane.getByRole('button', { name: '元に戻す' });
  const redo = studioPane.getByRole('button', { name: 'やり直す' });
  const version = studioPane.locator('#entry-version');
  await expect(undo).toBeDisabled();
  await version.pressSequentially('1.0.0');
  await version.press('ControlOrMeta+z');
  await expect(version).toHaveValue('');
  await expect(undo).toBeDisabled();
  await redo.click();
  await expect(version).toHaveValue('1.0.0');
  await studioPane.getByText('日時指定', { exact: true }).click();
  await expect(studioPane.locator('#entry-published-at')).toBeVisible();
  await undo.click();
  await expect(studioPane.locator('#entry-published-at')).toHaveCount(0);
  const previewShare = studioPane.locator('.entry-preview').getByRole('button', { name: '告知画像' });
  await expect(previewShare).toHaveCount(0);
  await studioPane.locator('#entry-content-ja').fill('初期リリースを公開しました。');
  const share = page.getByRole('dialog', { name: '告知画像' });
  const canvas = share.locator('canvas');
  const language = share.getByRole('combobox', { name: '言語' });
  await previewShare.click();
  await expect(canvas).toBeVisible();
  await expect(language).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(share).toHaveCount(0);
  await studioPane.locator('.chg-studio__foot button[type="submit"]').click();

  await expect(page.getByText('更新履歴を追加しました。', { exact: true }).first()).toBeVisible();
  await expect(page.locator('.entry-row--timeline')).toHaveCount(1);
  await expect(page.locator('.entry-legend')).toHaveCount(0);
  const missing = page.getByRole('button', { name: /未翻訳あり/ });
  await expect(missing).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  const actions = page.locator('.page-head__actions .btn');
  await expect(actions).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  for (const action of await actions.all()) {
    await expect(action).toBeVisible();
    expect(await action.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole('button', { name: '公開 URL' }).click();
  const urlDialog = page.getByRole('dialog', { name: '公開 URL' });
  await expect(urlDialog.locator('.public-url-panel')).toBeVisible();
  await urlDialog.getByRole('button', { name: '閉じる' }).first().click();
  await expect(urlDialog).toHaveCount(0);

  await page.getByRole('button', { name: '1.0.0を編集' }).click();
  await expect(studioPane).toBeVisible();
  await studioPane.getByRole('button', { name: '対応言語を追加' }).click();

  const localesDialog = page.getByRole('dialog', { name: '対応言語' });
  await expect(localesDialog).toBeVisible();
  await localesDialog.getByRole('button', { name: '言語を追加', exact: true }).click();
  await localesDialog.getByRole('checkbox', { name: '英語', exact: true }).check();
  await localesDialog.getByRole('button', { name: '1件を追加', exact: true }).click();
  await localesDialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(localesDialog).toHaveCount(0);

  const enTab = studioPane.locator('#language-panel-en-tab');
  await expect(enTab).toBeVisible();
  await enTab.click();
  await expect(studioPane.locator('figure.source-text')).toContainText('初期リリースを公開しました。');
  await studioPane.locator('.chg-studio__foot button[type="submit"]').click();

  await expect(page.locator('.entry-row--timeline .locale-status-chip.is-filled')).toHaveCount(0);
  await expect(page.locator('.entry-row--timeline .locale-status-chip.is-empty')).toContainText('en 未翻訳');

  await page.getByRole('button', { name: '1.0.0を編集' }).click();
  await studioPane.locator('#language-panel-en-tab').click();
  const english = studioPane.locator('#entry-content-en');
  const save = studioPane.locator('.chg-studio__foot button[type="submit"]');
  await expect(undo).toBeDisabled();
  await expect(save).toBeDisabled();
  await english.pressSequentially('Initial');
  await studioPane.locator('#language-panel-ja-tab').click();
  await undo.click();
  await expect(english).toBeVisible();
  await expect(english).toHaveValue('');
  await expect(save).toBeDisabled();
  await english.press('ControlOrMeta+Shift+z');
  await expect(english).toHaveValue('Initial');
  await expect(save).toBeEnabled();
  await english.fill('Initial release published.');
  await studioPane.locator('.chg-studio__foot button[type="submit"]').click();
  await expect(page.locator('.entry-row--timeline .locale-status-chip')).toHaveCount(0);

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
  await page.locator('.entry-row--timeline').getByRole('button', { name: '告知画像' }).click();
  await expect(canvas).toBeVisible();
  await expect(language).toHaveValue('ja');
  await page.keyboard.press('?');
  await page.keyboard.press('c');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(studioPane).not.toBeVisible();
  await page.screenshot({ animations: 'disabled', path: process.env.LOGSET_SHARE_SCREENSHOT ?? testInfo.outputPath('04-logset-share-card.png') });

  const image = () => canvas.evaluate(async (node: HTMLCanvasElement) => {
    const pixels = node.getContext('2d')!.getImageData(0, 0, node.width, node.height).data;
    return new Uint8Array(await crypto.subtle.digest('SHA-256', pixels)).join(',');
  });
  const background = () => canvas.evaluate((node: HTMLCanvasElement) =>
    node.getContext('2d')!.getImageData(0, 0, 1, 1).data[0]!);
  const dark = await image();
  const darkBackground = await background();
  await share.getByRole('radio', { name: 'ライト' }).click();
  await expect.poll(background).toBeGreaterThan(darkBackground);
  await share.getByRole('radio', { name: 'ダーク' }).click();
  await expect.poll(image).toBe(dark);
  await language.selectOption('en');
  await expect.poll(image).not.toBe(dark);

  const downloading = page.waitForEvent('download');
  await share.getByRole('button', { name: 'PNG を保存' }).click();
  const png = await readFile(await (await downloading).path());
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  await share.getByRole('button', { name: '画像をコピー' }).click();
  await expect(page.getByText('画像をコピーしました。', { exact: true }).first()).toBeVisible();
  const copied = await canvas.evaluate(async (node: HTMLCanvasElement) => {
    const [item] = await navigator.clipboard.read();
    if (!item) throw new Error('クリップボードが空です。');
    const bitmap = await createImageBitmap(await item.getType('image/png'));
    const copy = document.createElement('canvas');
    copy.width = bitmap.width;
    copy.height = bitmap.height;
    copy.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    return copy.toDataURL() === node.toDataURL();
  });
  expect(copied).toBe(true);
  await page.keyboard.press('Escape');
  await expect(share).toHaveCount(0);

  const outputs = await page.request.get('/api/v1/logset/outputs');
  const output = '/api/v1/logset/outputs/' + (await outputs.json()).data[0].id;
  const created = await page.request.post(output + '/entries', {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      version: '1.1.0', publishedAt: Date.now(),
      localizations: [{ locale: 'ja', content: '新しいステージを追加しました。' }],
    },
  });
  expect(created.status()).toBe(201);
  expect((await created.json()).data.missingLocales).toEqual(['en']);
  const detail = await page.request.get(output);
  expect((await detail.json()).data.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ version: '1.1.0', missingLocales: ['en'] }),
    expect.objectContaining({ version: '1.0.0', missingLocales: [] }),
  ]));
  await page.reload();
  const rows = page.locator('.entry-row--timeline');
  await expect(rows).toHaveCount(2);
  await expect(missing).toContainText('1');
  const context = new URL(page.url()).searchParams;
  expect(context.get('circle')).toBe(account.circleId);
  expect(context.get('work')).toBe(account.workId);
  expect(context.get('from')).toBe('account');
  await missing.click();
  context.set('untranslated', '1');
  await page.getByTitle('絞り込み', { exact: true }).click();
  const search = page.getByLabel('キーワードで絞り込み');
  await search.pressSequentially('1.1');
  await expect(search).toBeFocused();
  context.set('q', '1.1');
  await expect(page).toHaveURL(url => url.searchParams.toString() === context.toString());
  await page.reload();
  await expect(missing).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await expect(search).toHaveValue('1.1');
  await page.goBack();
  await expect(missing).toHaveAttribute('aria-pressed', 'false');
  await expect(rows).toHaveCount(2);
  await expect(search).toHaveValue('');
  await page.goForward();
  await expect(search).toHaveValue('1.1');
  await expect(missing).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('1.1.0');
  await page.keyboard.press('j');
  await expect(rows).toBeFocused();
  await page.keyboard.press('Escape');
  await page.screenshot({ animations: 'disabled', path: process.env.MISSING_LOCALE_SCREENSHOT ?? testInfo.outputPath('05-multilingual-missing-filter.png') });
  await rows.getByRole('button', { name: '1.1.0を編集' }).click();
  await studioPane.locator('#language-panel-en-tab').click();
  await studioPane.locator('#entry-content-en').fill('Added a new stage.');
  const saving = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/logset/entries/'));
  await studioPane.locator('.chg-studio__foot button[type="submit"]').click();
  expect((await (await saving).json()).data.missingLocales).toEqual([]);
  await expect(rows).toHaveCount(0);
  await expect(missing).toContainText('0');
  await page.getByRole('button', { name: '絞り込みを解除' }).click();
  await expect(search).toBeFocused();
  await expect(rows).toHaveCount(2);
  await expect(rows.locator('.locale-status-chip')).toHaveCount(0);

  const sharedUrl = `/app/changelogs?circle=${account.circleId}&work=${account.workId}&channel=beta&platform=windows`;
  await page.goto(sharedUrl);
  await page.getByRole('button', { name: '項目設定', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
  await expect(page).toHaveURL(url => !url.searchParams.has('channel') && !url.searchParams.has('platform'));

  const db = openTestDatabase('changelog_outputs');
  try {
    db.prepare(`UPDATE changelog_outputs SET update_types_json='["修正"]' WHERE work_id=?`).run(account.workId);
    db.prepare(`UPDATE changelog_entries SET release_channel='stable', platforms_json='["linux"]'
      WHERE output_id IN (SELECT id FROM changelog_outputs WHERE work_id=?)`).run(account.workId);
  } finally {
    db.close();
  }
  await page.goto(sharedUrl);
  await expect(rows).toHaveCount(2);
  await expect(page.locator('.entry-filters select[aria-label="チャンネル"]')).toHaveCount(0);
  await expect(page.locator('.entry-filters select[aria-label="対象プラットフォーム"]')).toHaveCount(0);

  await page.getByTitle('絞り込み', { exact: true }).click();
  await page.getByRole('button', { name: /^修正：表示中/ }).click();
  await page.getByRole('button', { name: 'すべての更新種別を表示' }).click();
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(url => !url.searchParams.has('hide'));

  const recordDir = process.env.RECORD_WALKTHROUGH_DIR;
  if (recordDir) {
    const state = await page.context().storageState();
    const baseURL = new URL(page.url()).origin;
    const recCtx = await browser.newContext({
      baseURL,
      storageState: state,
      viewport: { width: 1440, height: 900 },
      recordVideo: { dir: recordDir, size: { width: 1280, height: 720 } },
    });
    try {
      const recPage = await recCtx.newPage();
      await recPage.goto(`/app?circle=${account.circleId}&work=${account.workId}`);
      await expect(recPage.locator('.overview-hero')).toBeVisible();
      await recPage.waitForTimeout(700);

      await recPage.getByRole('button', { name: /^作業対象を切り替える/ }).first().click();
      await recPage.waitForTimeout(700);
      await recPage.keyboard.press('Escape');

      await recPage.goto(`/app/links?circle=${account.circleId}&work=${account.workId}`);
      await recPage.waitForTimeout(700);

      await recPage.goto(`/app/banners?circle=${account.circleId}&work=${account.workId}`);
      await recPage.waitForTimeout(700);

      await recPage.goto(`/app/changelogs?circle=${account.circleId}&work=${account.workId}`);
      await expect(recPage.locator('.entry-row--timeline')).toHaveCount(2);
      await recPage.getByRole('button', { name: '1.0.0を編集' }).click();
      await expect(recPage.locator('.chg-studio__pane')).toBeVisible();
      await recPage.locator('#language-panel-en-tab').click();
      await recPage.waitForTimeout(900);

      await recPage.goto(`/app/clip/projects/${account.workId}/issues?circle=${account.circleId}&work=${account.workId}`);
      await expect(recPage.locator('.clip-page')).toBeVisible();
      await recPage.waitForTimeout(800);
    } finally {
      await recCtx.close();
    }
  }
});
