import { randomUUID } from 'node:crypto';
import { test, expect, openTestDatabase } from './support/fixtures';

test('v2.1 UX 改修 11 項目を一括検証（公開画面・認証・オンボーディング・ロゴ遷移・言語既定・API連携モーダル・ログアウト・法務/Docs・Reduced Motion・スクショ速度）', async ({ page, account }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (
      text.includes('ERR_BLOCKED_BY_CLIENT')
      || text.includes('status of 401')
      || text.includes("Content Security Policy directive 'style-src")
    ) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.localStorage.removeItem('arito:onboarding:v1:account'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const tour = page.locator('[data-onboarding-tour="account"]');
  await expect(tour).toBeVisible();
  await expect(tour.locator('.onboarding-tour__visual')).toBeVisible();
  await expect(tour.locator('.onboarding-tour__visual')).toHaveAttribute('aria-hidden', 'true');
  await expect(tour.getByRole('heading', { name: '対象を切り替える' })).toBeVisible();
  await page.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(tour.locator('.onboarding-tour__visual')).toBeVisible();
  await expect(tour.getByRole('heading', { name: '4 ツールへすぐ移動' })).toBeVisible();
  await page.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(tour.locator('.onboarding-tour__visual')).toBeVisible();
  await expect(tour.getByRole('heading', { name: '言語とメンバー管理' })).toBeVisible();
  await page.getByRole('button', { name: 'はじめる', exact: true }).click();
  await expect(tour).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem('arito:onboarding:v1:account'))).toBe('1');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '概要', exact: true })).toBeVisible();
  await expect(tour).toHaveCount(0);

  await page.locator('.sidefoot button[aria-label="アカウントメニュー"]:visible').click();
  await page.getByRole('button', { name: '使い方ツアーを見る', exact: true }).click();
  await expect(tour).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tour).toHaveCount(0);

  await expect(page.locator('.overview-hero')).toBeVisible();
  await expect(page.locator('.overview-hero .stat-chip')).toHaveCount(2);
  await expect(page.locator('.overview-hero .stat-chip[aria-label]')).toHaveCount(0);
  await expect(page.locator('.overview-hero .stat-chip .vh')).toHaveCount(2);
  await expect(page.locator('.overview-tools .overview-tool')).toHaveCount(4);
  await expect(page.locator('.overview-tools .mini-ui[aria-hidden="true"]')).toHaveCount(4);
  await expect(page.locator('.overview-tools .overview-tool__badge .vdot')).toHaveCount(4);
  await expect(page.locator('ul.work-tiles .work-tile')).toHaveCount(1);
  await expect(page.locator('ul.work-tiles .work-tile__dot .vdot')).toHaveCount(4);
  await expect(page.getByRole('heading', { name: 'はじめにやること' })).toHaveCount(0);
  await expect(page.locator('.overview-status-grid')).toHaveCount(0);
  await expect(page.getByText('やりたいことから探す')).toHaveCount(0);
  await expect(page.getByText('URL を変えずにリンク先を差し替え')).toHaveCount(0);
  const visibleChars = await page.evaluate(() => {
    const main = document.querySelector('main');
    if (!main) return 9999;
    const clone = main.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('.vh, svg, .mini-ui').forEach((el) => el.remove());
    return (clone.textContent ?? '').replace(/\s+/g, '').length;
  });
  expect(visibleChars, `/app visible chars (${visibleChars}) should stay minimal`).toBeLessThan(180);

  await page.goto(`/app/circles/${account.circleId}/works/${account.workId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'UI 検証作品', exact: true })).toBeVisible();
  await expect(page.locator('#languages .row__title').first()).toContainText('日本語');
  await expect(page.locator('#languages .row__title').first()).toContainText('基準');

  const logoNavStart = Date.now();
  await page.locator('.navpanel__top a.brand').click();
  await expect(page).toHaveURL(/\/app(?:\?.*)?$/);
  await expect(page.getByRole('heading', { name: '概要', exact: true })).toBeVisible();
  expect(Date.now() - logoNavStart).toBeLessThan(1_000);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/app/circles/${account.circleId}/settings`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'サークル設定', exact: true })).toBeVisible();
  await page.locator('.mhead__brand a.brand').click();
  await expect(page).toHaveURL(/\/app(?:\?.*)?$/);
  await expect(page.getByRole('heading', { name: '概要', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(`/app/circles/${account.circleId}/settings`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('プランと利用状況')).toHaveCount(0);
  await page.goto(`/app/circles/${account.circleId}/billing`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'ページが見つかりません' })).toBeVisible();

  await page.goto('/app/account/profile', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.status--ok[aria-label]')).toHaveCount(0);
  await expect(page.locator('.status--ok .vh')).toHaveText('確認済み');
  const devSwitch = page.getByRole('switch', { name: '開発者向けメニューを表示' });
  await devSwitch.click();
  await page.waitForLoadState('networkidle');
  await page.goto(`/app/circles/${account.circleId}/integrations`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '連携を作成', exact: true }).click();
  const integrationDialog = page.getByRole('dialog', { name: 'API 連携を作成', exact: true });
  await expect(integrationDialog).toBeVisible();
  await expect(integrationDialog.getByRole('radio', { name: '読み取り専用', exact: true })).toBeVisible();
  await expect(integrationDialog.getByRole('radio', { name: '制作・更新向け', exact: true })).toBeVisible();
  await expect(integrationDialog.getByRole('radio', { name: 'カスタム', exact: true })).toBeVisible();
  const countEl = integrationDialog.getByTestId('integration-perm-count');
  await expect(countEl).toContainText('2件');
  await integrationDialog.getByRole('radio', { name: '読み取り専用', exact: true }).click();
  const readOnlyText = await countEl.innerText();
  expect(Number(readOnlyText.match(/\d+/)?.[0] ?? 0)).toBe(6);
  expect(await integrationDialog.locator('fieldset.integration-perm-card > legend').count()).toBeGreaterThanOrEqual(4);
  await expect(integrationDialog.getByRole('checkbox', { name: '契約の閲覧' })).toHaveCount(0);
  await integrationDialog.getByRole('radio', { name: '制作・更新向け', exact: true }).click();
  const creatorText = await countEl.innerText();
  expect(Number(creatorText.match(/\d+/)?.[0] ?? 0)).toBeGreaterThan(Number(readOnlyText.match(/\d+/)?.[0] ?? 0));
  expect(await integrationDialog.locator('.integration-perm-card').count()).toBeGreaterThanOrEqual(4);
  await page.keyboard.press('Escape');
  await expect(integrationDialog).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.press('Control+k');
  const palette = page.locator('.modal.palette[open]');
  await expect(palette).toBeVisible();
  const animName = await palette.evaluate((el) => getComputedStyle(el).animationName);
  expect(animName).toBe('none');
  await page.keyboard.press('Escape');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  await page.goto('/terms', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.lp-header')).toBeVisible();
  await expect(page.locator('.docs-toc-rail')).toBeVisible();
  await expect(page.locator('.docs-tabs')).toBeVisible();
  await page.locator('.docs-toc-rail a[href="#section-2"]').click();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('section-2');
  await page.goto('/tokushoho', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('全機能無料提供中・課金なし')).toBeVisible();
  await expect(page.locator('.docs-table--kv table[role="table"] tbody[role="rowgroup"] tr[role="row"] th[role="rowheader"]').first()).toBeVisible();
  await expect(page.locator('.docs-table--kv td[role="cell"]').first()).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/terms', { waitUntil: 'domcontentloaded' });
  const mobileHeights = await page.evaluate(() => {
    const subtab = document.querySelector<HTMLElement>('.docs-subtabs a')?.getBoundingClientRect().height ?? 0;
    const summary = document.querySelector<HTMLElement>('.docs-toc-mobile summary')?.getBoundingClientRect().height ?? 0;
    return { subtab, summary };
  });
  expect(mobileHeights.subtab).toBeGreaterThanOrEqual(44);
  expect(mobileHeights.summary).toBeGreaterThanOrEqual(44);
  await page.locator('.docs-toc-mobile summary').click();
  const tocLinkHeight = await page.locator('.docs-toc-mobile .docs-toc__list a').first().evaluate((el) => el.getBoundingClientRect().height);
  expect(tocLinkHeight).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto('/docs/integrations', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.docs-layout--three')).toBeVisible();
  await expect(page.locator('.docs-nav-rail')).toBeVisible();
  await expect(page.locator('.docs-toc-rail')).toBeVisible();
  const firstDocToc = page.locator('.docs-toc-rail .docs-toc__list a').first();
  const docTargetHash = await firstDocToc.getAttribute('href');
  const expectedDocHeadingId = decodeURIComponent((docTargetHash ?? '').split('#')[1] ?? '');
  await firstDocToc.click();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(expectedDocHeadingId);
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(page.locator('.docs-toc-rail')).toBeHidden();
  await expect(page.locator('.docs-toc-mobile')).toBeVisible();
  await page.goto('/docs/ai-search', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'AI 検索の送信内容と入力の扱い' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('.docs-toc-rail a[href="#payload"]').click();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('payload');

  await page.goto('/app', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: '概要', exact: true })).toBeVisible();
  await page.locator('.sidefoot button[aria-label="アカウントメニュー"]:visible').click();
  const feedbackBtn = page.getByRole('button', { name: '不具合の報告・ご意見', exact: true });
  await expect(feedbackBtn).toBeVisible();
  await feedbackBtn.click();
  const feedbackDialog = page.getByRole('dialog', { name: '不具合の報告・ご意見', exact: true });
  await expect(feedbackDialog).toBeVisible();
  const captureBtn = feedbackDialog.getByRole('button', { name: 'スクリーンショットを追加', exact: true });
  await captureBtn.hover();
  const captureStart = Date.now();
  await captureBtn.click();
  await expect(feedbackDialog.getByAltText('添付するスクリーンショット')).toBeVisible({ timeout: 5_000 });
  const captureMs = Date.now() - captureStart;
  expect(captureMs, `captureViewport took ${captureMs}ms`).toBeLessThan(1_000);
  await page.keyboard.press('Escape');
  await expect(feedbackDialog).toHaveCount(0);

  await page.route('**/api/v1/integrations/grants*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        data: {
          grants: [
            {
              source: 'remote_mcp',
              id: 'grant_legacy_billing',
              clientId: 'claude-code',
              clientName: 'Claude Code',
              circleNames: ['検証サークル'],
              scopes: ['circles.read', 'billing.read'],
              createdAt: 1_760_000_000_000,
              expiresAt: null,
            },
          ],
          nextCursor: null,
        },
      }),
    });
  });
  await page.goto('/app/account/integrations', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Claude Code', exact: true })).toBeVisible();
  await expect(page.locator('.grant-scopes')).toContainText('サークル情報の閲覧');
  await expect(page.locator('.grant-scopes')).not.toContainText('billing.read');
  await page.unroute('**/api/v1/integrations/grants*');

  await page.locator('.sidefoot button[aria-label="アカウントメニュー"]:visible').click();
  await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
  const logoutDialog = page.getByRole('dialog', { name: 'ログアウト', exact: true });
  await expect(logoutDialog).toBeVisible();
  await expect(logoutDialog.getByRole('radio')).toHaveCount(0);
  await expect(logoutDialog.getByText('このブラウザーのすべての ReleaseKit サービスからログアウトします。')).toBeVisible();
  let logoutScope: string | null = null;
  const logoutReq = page.waitForRequest((req) => req.url().endsWith('/api/v1/auth/logout') && req.method() === 'POST');
  await logoutDialog.getByRole('button', { name: 'ログアウト', exact: true }).click();
  const req = await logoutReq;
  logoutScope = (req.postDataJSON() as { scope?: string })?.scope ?? null;
  expect(logoutScope).toBe('all');
  await expect(page).toHaveURL(/\/signed-out$/);

  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
  const loginFootTop = await page.locator('.outside__foot').evaluate((el) => el.getBoundingClientRect().top);
  expect(loginFootTop).toBeGreaterThanOrEqual(790);
  const createAccountBtn = page.locator('.outside__links .btn--secondary.btn--block');
  await expect(createAccountBtn).toHaveText('アカウントを作成');

  await page.goto('/register', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'アカウントを作成', exact: true })).toBeVisible();
  const regFootTop = await page.locator('.outside__foot').evaluate((el) => el.getBoundingClientRect().top);
  expect(regFootTop).toBeGreaterThanOrEqual(790);
  const loginLinkBtn = page.locator('.outside__links .btn--secondary.btn--block');
  await expect(loginLinkBtn).toHaveText('ログイン');

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

for (const tool of ['clip', 'links', 'banners', 'changelogs'] as const) {
  test(`${tool} list shortcuts move, open, search and respect editors and dialogs`, async ({ page, account }, testInfo) => {
    const { circleId, workId } = account;
    const now = Date.now();
    const tables = { clip: 'error_issues', links: 'links', banners: 'banners', changelogs: 'changelog_outputs' } as const;
    const db = openTestDatabase(tables[tool]);
    try {
      if (tool === 'changelogs') {
        const output = randomUUID();
        db.prepare(`INSERT INTO work_language_receipts
          (work_id,circle_id,revision,primary_locale,locales_json,payload_hash,write_active,applied_at)
          VALUES(?,?,0,'ja-JP','["ja-JP"]',?,1,?)`).run(workId, circleId, '0'.repeat(64), now);
        db.prepare(`INSERT INTO changelog_outputs
          (id,public_id,circle_id,circle_name,work_id,work_name,name,created_by_user_id,created_at,updated_at)
          VALUES(?,?,?,'Sample',?,'Game','Updates','fixture',?,?)`)
          .run(output, randomUUID().replaceAll('-', '').slice(0, 16), circleId, workId, now, now);
        db.prepare('UPDATE work_language_receipts SET write_active=0 WHERE work_id=?').run(workId);
        for (const i of [0, 1]) {
          const entry = randomUUID();
          db.prepare(`INSERT INTO changelog_entries
            (id,output_id,version,published_at,created_by_user_id,updated_by_user_id,created_at,updated_at)
            VALUES(?,?,?,?,'fixture','fixture',?,?)`).run(entry, output, '1.0.' + i, now - i, now, now);
          db.prepare("INSERT INTO changelog_entry_localizations(entry_id,locale,content) VALUES(?,'ja-JP','Release')").run(entry);
        }
      } else if (tool === 'banners') {
        const insert = db.prepare(`INSERT INTO banners(id,scope,circle_id,name,priority,created_by_user_id,created_at,updated_at)
          VALUES(?,'circle',?,?,?,'fixture',?,?)`);
        for (let i = 0; i < 6; i++) insert.run(randomUUID(), circleId, 'Banner ' + i, i, now, now);
      } else if (tool === 'clip') {
        const insert = db.prepare(`INSERT INTO error_issues
          (id,circle_id,project_id,fingerprint,engine,status,error_name,message,title,occurrence_count,first_seen_at,last_seen_at,created_at,updated_at)
          VALUES(?,?,?,?,'web','open','Error','Sample',?,1,?,?,?,?)`);
        for (const i of [0, 1]) insert.run(randomUUID(), circleId, workId, randomUUID(), 'Error ' + i, now, now - i, now, now);
      } else {
        const insert = db.prepare(`INSERT INTO links(id,code,circle_id,work_id,destination_url,memo,created_by_user_id,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'fixture',?,?)`);
        for (const i of [0, 1]) insert.run(randomUUID(), randomUUID().slice(0, 7), circleId, workId,
          'https://example.com/' + i, 'Link ' + i, now - i, now);
      }
    } finally {
      db.close();
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const help = page.getByRole('dialog', { name: 'キーボードショートカット' });
    const active = page.locator('[data-keyboard-active]');
    const press = (key: string) => page.keyboard.press(key);
    const routes = {
      clip: ['clip/projects/' + workId + '/issues', '.clip-issue-row'],
      links: ['links?circle=' + circleId, '.link-row:not(.link-row--skeleton)'],
      banners: ['banners?circle=' + circleId, '.banner-card'],
      changelogs: ['changelogs?circle=' + circleId + '&work=' + workId, '.entry-row--timeline'],
    } as const;
    const [route, selector] = routes[tool];
    await page.goto('/app/' + route);
    const rows = page.locator(selector);
    await expect(rows.nth(1)).toBeVisible();
    await press('?');
    await expect(help).toBeVisible();
    await expect(help.locator('kbd').getByText('C', { exact: true })).toHaveCount(tool === 'clip' ? 0 : 1);
    if (tool === 'links') await page.screenshot({ path: testInfo.outputPath('02-keyboard-shortcuts.png') });
    for (const key of ['j', 'k', 'c', '/']) await press(key);
    await expect(active).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await press('?');
    await expect(help).toBeHidden();
    await press('Alt+j');
    await expect(active).toHaveCount(0);
    await press('j');
    await expect(rows.first()).toBeFocused();
    await press('j');
    await expect(rows.nth(1)).toBeFocused();
    await press('k');
    await expect(rows.first()).toBeFocused();
    await press('k');
    await expect(rows.first()).toBeFocused();
    await press('?');
    await expect(help).toBeVisible();
    await press('Escape');
    await expect(help).toBeHidden();
    await expect(active).toHaveCount(1);
    await press('Escape');
    await expect(active).toHaveCount(0);
    await press('/');
    const search = page.locator('input[type=search]:focus');
    await expect(search).toBeVisible();
    for (const key of 'jkc/?') await press(key);
    await expect(search).toHaveValue('jkc/?');
    await expect(active).toHaveCount(0);
    await expect(help).toBeHidden();
    await search.fill('');
    await search.blur();
    if (tool === 'banners') await press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(rows.nth(1)).toBeVisible();
    await press('j');
    await press('j');
    await press('Enter');
    if (tool === 'clip') {
      await expect(page.locator('.clip-triage-pane')).toBeVisible();
      await press('Enter');
      await expect(page.locator('.clip-triage-pane')).toHaveCount(0);
      await page.setViewportSize({ width: 800, height: 900 });
      await expect(page.locator('.clip-triage-toggle')).toHaveCount(0);
      await press('Enter');
      await expect(page).toHaveURL(/\/issues\/[\da-f-]+$/);
    } else if (tool === 'changelogs') {
      await expect(rows.nth(1)).toHaveClass(/is-editing/);
      await page.locator('#entry-version').blur();
      await page.locator('.entry-row__version').first().click();
      await press('c');
      await expect(page.locator('#entry-version')).toHaveValue('');
    } else {
      await expect(rows.nth(1)).toHaveClass(/is-selected/);
      await press('c');
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button').first().focus();
      for (const key of ['k', 'c', '/', '?']) await press(key);
      await expect(help).toHaveCount(0);
      await expect(rows.nth(1)).toHaveAttribute('data-keyboard-active', 'true');
      await expect(dialog).toHaveCount(1);
    }
  });
}
