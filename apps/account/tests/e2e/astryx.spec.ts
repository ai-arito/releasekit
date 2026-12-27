import type { Locator, Page } from '@playwright/test';
import { test, expect } from './support/fixtures';

async function navigate(page: Page, route: string) {
  if (new URL(page.url()).pathname === route) return;
  await page.locator(`a[href="${route}"], a[href^="${route}?"]`).first().click();
  await expect.poll(() => new URL(page.url()).pathname).toBe(route);
}

async function expectDesktopTabLabelsOneLine(page: Page) {
  const boxes = await page.locator('.wtabs--sidebar .wtabs__item').evaluateAll(items => items.map(item => {
    const rect = item.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }));
  expect(boxes).toHaveLength(5);
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(120);
    expect(box.height).toBeGreaterThanOrEqual(36);
  }
}

async function expectMobileTabLabelsWithinBounds(page: Page) {
  const bar = page.locator('.wtabs--mobile');
  await expect(bar).toBeVisible();
  const layouts = await bar.locator('.wtabs__item').evaluateAll(items => items.map(item => {
    const itemRect = item.getBoundingClientRect();
    const label = item.querySelector<HTMLElement>('.wtabs__mobile-label');
    if (!label) return { text: '', lines: 0, withinBounds: false };
    const range = document.createRange();
    range.selectNodeContents(label);
    const rects = Array.from(range.getClientRects()).filter(rect => rect.width && rect.height);
    const lines = new Set(rects.map(rect => Math.round(rect.top)));
    const withinBounds = rects.every(rect => rect.left >= itemRect.left - 1 && rect.right <= itemRect.right + 1);
    return { text: label.textContent?.trim() ?? '', lines: lines.size, withinBounds };
  }));
  expect(layouts).toHaveLength(5);
  for (const layout of layouts) {
    expect(layout.lines, `Mobile tab label "${layout.text}" should occupy one line`).toBe(1);
    expect(layout.withinBounds, `Mobile tab label "${layout.text}" should stay within its item`).toBe(true);
  }
}

async function textGeometry(control: Locator, label: string) {
  return control.evaluate((element, text) => {
    const controlRect = element.getBoundingClientRect();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.trim() !== text) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      return {
        control: { left: controlRect.left, right: controlRect.right },
        fragments: Array.from(range.getClientRects()).map(rect => ({ left: rect.left, right: rect.right })),
      };
    }
    return null;
  }, label);
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: 認証後の主要画面とテーマ永続化`, async ({ page, account }, info) => {
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    if (theme === 'light') {
      await page.locator('.sidefoot button[aria-label="アカウントメニュー"]:visible, .mhead__end button[aria-label="アカウントメニュー"]:visible').click();
      const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().includes('/account'));
      await page.getByRole('radio', { name: 'ライト', exact: true }).click();
      expect((await saved).ok()).toBeTruthy();
      await page.keyboard.press('Escape');
    }
    await page.waitForLoadState('networkidle');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const screens = [
      ['account', '/app', '概要'],
      ['circles', '/app/circles', 'サークル'],
      ['circle', `/app/circles/${account.circleId}`, 'UI 検証サークル'],
      ['works', `/app/circles/${account.circleId}/works`, '作品'],
      ['work', `/app/circles/${account.circleId}/works/${account.workId}`, 'UI 検証作品'],
      ['profile', '/app/account/profile', 'プロフィール'],
      ['security', '/app/account/security', 'ログインとセキュリティ'],
    ];
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(error.message));
    for (const [name, route, heading] of screens) {
      await page.goto(route!, { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { name: heading!, exact: true }).first()).toBeVisible();
      await expect(page.locator('.skel, .skeleton-card')).toHaveCount(0);
      await expect(page.getByText('読み込み中', { exact: true })).toHaveCount(0);
      await expect(page.getByText('取得失敗', { exact: true })).toHaveCount(0);
      if (name === 'account') await expectDesktopTabLabelsOneLine(page);
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const file = info.outputPath(`${name}-${theme}.png`);
      await page.screenshot({ path: file, fullPage: true });
      await info.attach(`${name}-${theme}`, { path: file, contentType: 'image/png' });
    }
    for (const width of [320, 375] as const) {
      await page.setViewportSize({ width, height: 700 });
      await page.evaluate(() => document.fonts.ready);
      await expectMobileTabLabelsWithinBounds(page);
      const sessionSection = page.locator('.section').filter({
        has: page.getByRole('heading', { name: 'ログイン中の端末', exact: true }),
      });
      const actions = sessionSection.locator('.section__actions');
      const actionButtons = actions.getByRole('button');
      await expect(actionButtons).toHaveCount(2);
      const actionBounds = await actions.boundingBox();
      if (!actionBounds) throw new Error('Session action group has no layout bounds');
      const buttonBounds = await actionButtons.evaluateAll(buttons => buttons.map(button => {
        const rect = button.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      }));
      for (const rect of buttonBounds) {
        expect(rect.left).toBeGreaterThanOrEqual(actionBounds.x - 1);
        expect(rect.right).toBeLessThanOrEqual(actionBounds.x + actionBounds.width + 1);
        expect(rect.top).toBeGreaterThanOrEqual(actionBounds.y - 1);
        expect(rect.bottom).toBeLessThanOrEqual(actionBounds.y + actionBounds.height + 1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const securityFile = info.outputPath(`security-actions-${width}-${theme}.png`);
      await page.screenshot({ path: securityFile, fullPage: true });
      await info.attach(`security-actions-${width}-${theme}`, { path: securityFile, contentType: 'image/png' });

      await page.locator('.mhead__end button[aria-label="アカウントメニュー"]:visible').click();
      const menu = page.getByRole('dialog', { name: 'アカウントメニュー' });
      await expect(menu).toBeVisible();
      for (const label of ['ライト', 'ダーク', '自動']) {
        const radio = menu.getByRole('radio', { name: label, exact: true });
        await expect(radio).toBeVisible();
        await expect(radio).toHaveText(label);
        const labelElement = radio.locator(':scope > span').last();
        await expect(labelElement).toHaveText(label);
        const labelSize = await labelElement.evaluate(element => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }));
        expect(labelSize.scrollWidth).toBeLessThanOrEqual(labelSize.clientWidth);
        const geometry = await textGeometry(labelElement, label);
        if (!geometry) throw new Error(`Theme label text not found: ${label}`);
        expect(geometry.fragments).toHaveLength(1);
        expect(geometry.fragments[0]!.left).toBeGreaterThanOrEqual(geometry.control.left - 1);
        expect(geometry.fragments[0]!.right).toBeLessThanOrEqual(geometry.control.right + 1);
      }
      const menuFile = info.outputPath(`theme-menu-${width}-${theme}.png`);
      await page.screenshot({ path: menuFile, fullPage: true });
      await info.attach(`theme-menu-${width}-${theme}`, { path: menuFile, contentType: 'image/png' });
      await menu.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(menu).not.toBeVisible();
    }
    await page.goto(`/app/circles/${account.circleId}/works/${account.workId}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'UI 検証作品', exact: true })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.setViewportSize({ width: 390, height: 780 });
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('.rail, .mnav')).toHaveCount(0);
    await expect(page.locator('.wtabs--mobile')).toBeVisible();
    await expect(page.locator('.app')).not.toHaveClass(/is-drawer/);
    const menuTrigger = page.getByRole('button', { name: 'メニューを開く', exact: true });
    await expect(menuTrigger).toBeVisible();
    await menuTrigger.click();
    const drawer = page.locator('.sidebar');
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('.wtabs--sidebar')).toHaveCount(0);
    await expect(drawer.getByRole('link', { name: '作品一覧', exact: true })).toBeVisible();
    await expect(page.locator('.wtabs--mobile').getByRole('link', { name: '更新履歴', exact: true })).toBeVisible();
    await expect(page.locator('.wtabs--mobile').getByRole('link', { name: 'エラー監視', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const mobileTabsFile = info.outputPath(`mobile-drawer-390-${theme}.png`);
    await page.screenshot({ path: mobileTabsFile, fullPage: true });
    await info.attach(`mobile-drawer-390-${theme}`, { path: mobileTabsFile, contentType: 'image/png' });
    await page.keyboard.press('Escape');
    await expect(page.locator('.app')).not.toHaveClass(/is-drawer/);
    expect(failures).toEqual([]);
  });
}

test('統合サイドバーのサービス一覧とインラインサブ階層が現在地を示し、移動できる', async ({ page, account }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/circles/${account.circleId}/works/${account.workId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'UI 検証作品', exact: true })).toBeVisible();

  await expect(page.locator('.rail, .mnav')).toHaveCount(0);
  await expect(page.locator('.sidebar')).toBeVisible();
  const workTabs = page.locator('.wtabs--sidebar');
  await expect(workTabs.locator('.wtabs__item')).toHaveCount(5);
  const overviewTab = workTabs.getByRole('link', { name: '作品ホーム' });
  await expect(overviewTab).toHaveAttribute('href', `/app/circles/${account.circleId}/works/${account.workId}`);
  const positions = () => workTabs.locator('.wtabs__item').evaluateAll(items => items.map(item => item.getBoundingClientRect().y));
  await page.evaluate(() => document.fonts.ready);
  const initial = await positions();
  for (const name of ['リンク', 'バナー', '更新履歴', 'エラー監視']) {
    const tab = workTabs.locator('.wtabs__item', { hasText: name });
    await tab.click();
    await expect(tab).toHaveClass(/is-current|is-parent/);
    expect(await positions()).toEqual(initial);
    expect(await tab.getAttribute('href')).toMatch(/^\/app\/(?:links|banners|changelogs|clip(?:\/projects\/[^/]+\/issues)?)\?/);
  }

  await page.goto(`/app/circles/${account.circleId}`, { waitUntil: 'domcontentloaded' });
  const subNav = page.locator('.sidebar .nav');
  await expect(page.locator('.sidebar').getByRole('link', { name: 'サークルホーム', exact: true })).toHaveCount(1);
  expect(await positions()).toEqual(initial);
  await expect(subNav).toBeVisible();
  for (const name of ['作品一覧', 'メンバー', '権限', 'サークル設定']) {
    await expect(subNav.getByRole('link', { name, exact: true })).toBeVisible();
  }
  await expect(subNav.getByRole('link', { name: 'API 連携', exact: true })).toHaveCount(0);
  await expect(subNav.getByRole('link', { name: 'プランと支払い', exact: true })).toHaveCount(0);
  await subNav.getByRole('link', { name: 'メンバー', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/circles/${account.circleId}/members`));
  await expect(page.getByRole('heading', { name: 'メンバー', exact: true }).first()).toBeVisible();

  await page.goto('/app/account/security', { waitUntil: 'domcontentloaded' });
  for (const name of ['プロフィール', 'ログインとセキュリティ', '許可したアプリ']) {
    await expect(subNav.getByRole('link', { name, exact: true })).toBeVisible();
  }
  await subNav.getByRole('link', { name: 'プロフィール', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/account\/profile(?:\?.*)?$/);
  await expect(page.getByRole('heading', { name: 'プロフィール', exact: true }).first()).toBeVisible();

  await page.goto('/app', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^作業対象を切り替える/ }).click();
  await page.getByRole('link', { name: 'サークル・作品の管理', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/circles$/);
  await expect(page.getByRole('heading', { name: 'サークル', exact: true }).first()).toBeVisible();
});

test('/billing ルート・請求 API・料金セクション・Clef 表記・常時言語ピルは存在しない', async ({ page, account }) => {
  await page.goto('/app', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.overview-hero')).toBeVisible();
  await expect(page.locator('.overview-hero .tag')).toHaveCount(0);

  await page.keyboard.press('Control+k');
  const palette = page.locator('.modal.palette[open]');
  await expect(palette).toBeVisible();
  expect(await palette.textContent()).not.toContain('Clef');
  await page.keyboard.press('Escape');

  await page.goto(`/app/circles/${account.circleId}/billing`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'ページが見つかりません' })).toBeVisible();
  const apiRes = await page.request.get(`/api/v1/circles/${account.circleId}/billing`);
  expect(apiRes.status()).toBe(404);
  const crossOriginWebhook = await page.request.post('/api/stripe/webhook', { data: '{}' });
  expect(crossOriginWebhook.status()).toBe(403);
  const sameOriginWebhook = await page.request.post('/api/stripe/webhook', { data: '{}', headers: { Origin: new URL(page.url()).origin } });
  expect(sameOriginWebhook.status()).toBe(404);

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#lp-pricing')).toHaveCount(0);

  await page.goto('/docs/ai-search', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'AI 検索の送信内容と入力の扱い' })).toBeVisible();
  expect(await page.locator('main').textContent()).not.toContain('Clef');

  await page.goto('/privacy', { waitUntil: 'domcontentloaded' });
  expect(await page.locator('main').textContent()).not.toContain('Clef');
});

test('375px: 長い作品名は折り返して横スクロールしない', async ({ page, account }, info) => {
  await page.setViewportSize({ width: 375, height: 780 });
  await page.goto(`/app/circles/${account.circleId}/works/${account.workId}`, { waitUntil: 'domcontentloaded' });

  const main = page.locator('.main');
  const heading = page.locator('.work-identity h1');
  await expect(heading).toHaveText('UI 検証作品');
  const normalTitleLines = await heading.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set(Array.from(range.getClientRects()).map(rect => Math.round(rect.top))).size;
  });
  expect(normalTitleLines).toBe(1);

  const longTitle = 'PR298-Long-Notification-Width-Regression-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  await page.getByRole('button', { name: '作品を編集', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '作品を編集', exact: true });
  await editor.getByLabel('作品名').fill(longTitle);
  const saved = page.waitForResponse(response => response.request().method() === 'PUT'
    && response.url().endsWith(`/circles/${account.circleId}/works/${account.workId}`));
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  expect((await saved).ok()).toBeTruthy();
  await expect(heading).toHaveText(longTitle);
  await page.evaluate(() => document.fonts.ready);

  const titleLayout = await heading.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const fragments = Array.from(range.getClientRects()).filter(rect => rect.width && rect.height);
    return {
      text: element.textContent,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      lines: new Set(fragments.map(rect => Math.round(rect.top))).size,
      withinBounds: fragments.every(rect => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
        && rect.left >= 0 && rect.right <= innerWidth),
    };
  });
  expect(titleLayout.text).toBe(longTitle);
  expect(titleLayout.scrollWidth).toBeLessThanOrEqual(titleLayout.clientWidth);
  expect(titleLayout.lines).toBeGreaterThan(1);
  expect(titleLayout.withinBounds).toBe(true);
  const mainWidth = await main.evaluate(element => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
  expect(mainWidth.scrollWidth).toBeLessThanOrEqual(mainWidth.clientWidth);

  const screenshot = info.outputPath('long-work-title-375.png');
  await page.screenshot({ path: screenshot, fullPage: true });
  await info.attach('long-work-title-375', { path: screenshot, contentType: 'image/png' });
});

test('390px: 概要とサークルホームのツール状態と作品グリッドが横スクロールなしで読める', async ({ page, account }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const screens = [
    ['/app', '概要'],
    [`/app/circles/${account.circleId}`, 'UI 検証サークル'],
  ] as const;

  for (const [route, heading] of screens) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible();

    await expect(page.locator('.home-stack')).toBeVisible();
    const workTiles = page.locator('.work-tiles .work-tile');
    await expect(workTiles.first()).toBeVisible();
    await expect(workTiles.first().locator('.work-tile__dot .vdot')).toHaveCount(4);
    for (const name of ['リンク', 'バナー', '更新履歴', 'エラー監視']) {
      await expect(workTiles.first().locator(`.work-tile__dot[title^="${name}:"]`)).toHaveCount(1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('ダイアログの閉じる・必須検証・送信が D1 に反映される', async ({ page, account }, info) => {
  await page.goto('/app/circles', { waitUntil: 'domcontentloaded' });
  await navigate(page, `/app/circles/${account.circleId}`);
  await navigate(page, `/app/circles/${account.circleId}/works`);
  await page.getByRole('button', { name: '作品を作成', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '作品を作成', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await page.getByRole('button', { name: '作品を作成', exact: true }).click();
  await dialog.getByRole('button', { name: '作成', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('作品名')).toBeFocused();
  await dialog.getByLabel('作品名').fill('ダイアログから作成した作品');
  const result = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/circles/${account.circleId}/works`));
  await dialog.getByRole('button', { name: '作成', exact: true }).click();
  expect((await result).ok()).toBeTruthy();
  await expect(dialog).not.toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.goto(`/app/circles/${account.circleId}/works`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('link', { name: 'ダイアログから作成した作品', exact: true })).toBeVisible();
  const stored = await page.request.get(`/api/v1/circles/${account.circleId}/works`);
  expect(stored.ok()).toBeTruthy();
  expect(JSON.stringify(await stored.json())).toContain('ダイアログから作成した作品');
  await info.attach('created-work', { body: await page.screenshot(), contentType: 'image/png' });
});

test('3スコープ統合ナビ: スイッチャーに言語ラベルを出さず、統合ツール中もサークル管理と個人設定へ1クリック到達できる', async ({ page, account }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const langRes = await page.request.put(`/api/v1/circles/${account.circleId}/works/${account.workId}/languages`, {
    headers: { Origin: `http://localhost:${process.env.E2E_PORT ?? '8797'}` },
    data: { primaryLocale: 'ja', locales: ['ja', 'en'] },
  });
  expect(langRes.ok()).toBeTruthy();

  await page.goto(`/app/links?circle=${account.circleId}&work=${account.workId}`, { waitUntil: 'domcontentloaded' });
  const switcherTrigger = page.getByRole('button', { name: /^作業対象を切り替える/ });
  await expect(switcherTrigger).toBeVisible();
  await switcherTrigger.click();
  const workCol = page.locator('.wsp__col[aria-label="作品"]');
  await expect(workCol.getByRole('button', { name: 'UI 検証作品', exact: true })).toBeVisible();
  await expect(workCol.locator('.opt__sub')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const mgmtGroup = page.locator('.sidebar .side-mgmt-group');
  await expect(mgmtGroup).toBeVisible();
  await expect(page.locator('.wtabs--sidebar').getByText('作品ホーム')).toBeVisible();
  for (const name of ['サークルホーム', '作品一覧', 'メンバー', '権限', 'サークル設定']) {
    await expect(mgmtGroup.getByRole('link', { name, exact: true })).toBeVisible();
  }

  await page.keyboard.press('[');
  await expect(page.locator('.app')).toHaveClass(/is-collapsed/);
  await expect(mgmtGroup).toBeHidden();
  await expect.poll(async () => Math.round((await page.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(60);
  await page.keyboard.press('[');

  await page.locator('.sidefoot button[aria-label="アカウントメニュー"]:visible').click();
  const menu = page.getByRole('dialog', { name: 'アカウントメニュー' });
  await expect(menu.getByRole('link', { name: 'プロフィール', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'ログインとセキュリティ', exact: true })).toBeVisible();
  const grantsLink = menu.getByRole('link', { name: '許可したアプリ', exact: true });
  await expect(grantsLink).toBeVisible();
  await grantsLink.click();

  await expect(page).toHaveURL(/\/app\/account\/integrations/);
  const backLink = page.locator('a.page-back');
  await expect(backLink).toBeVisible();
  await expect(backLink).toContainText('UI 検証作品');
});
