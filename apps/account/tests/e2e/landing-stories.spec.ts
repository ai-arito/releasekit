import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { attachVirtualAuthenticator } from './support/passkey';

const SERVICE_LP_EXPECTATIONS = [
  {
    route: '/li1',
    name: 'リンク',
    appPath: '/app/links',
    guidePath: '/docs/links/embed-guide',
  },
  {
    route: '/banner',
    name: 'バナー',
    appPath: '/app/banners',
    guidePath: null,
  },
  {
    route: '/logset',
    name: '更新履歴',
    appPath: '/app/changelogs',
    guidePath: '/docs/changelogs/guide',
  },
  {
    route: '/clip',
    name: 'エラー監視',
    appPath: '/app/clip',
    guidePath: null,
  },
] as const;

const DEVELOPER_ONLY_TERMS = [
  'API・MCP',
  'API 連携',
  'API キー',
  'Remote MCP',
  '公開 JSON',
  'CORS',
  'HTTP 302',
  'UnityWebRequest',
  'await fetch(',
  'TypeError',
  'rmmz_sprites.js',
  'scene3.ks',
  '開発者向け',
  'エッジ配信',
  'MIT ライセンス',
  '再ビルド',
  '特定商取引法に基づく表記',
] as const;

const BASELINE_UIPROVIDER_CSP_HASH = 'sha256-/i2+VVt2qoVh0Ag9OWwyc9593DCZeYGAv6SliqVbheY=';

async function blockExternalRequests(page: Page) {
  await page.route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname;
    return host === 'localhost' || host === '127.0.0.1'
      ? route.continue()
      : route.abort('blockedbyclient');
  });
}

function captureRuntimeErrors(page: Page): { consoleErrors: string[]; pageErrors: string[] } {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (
      text.includes('ERR_BLOCKED_BY_CLIENT')
      || text.includes('status of 401')
      || text.includes(BASELINE_UIPROVIDER_CSP_HASH)
    ) {
      return;
    }
    consoleErrors.push(text);
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  return { consoleErrors, pageErrors };
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
}

test('公開LPのエラー監視と非対称グリッド・同期デモ巡回と停止・キーボード操作・段階的開示・テーマ保持・CSPを検証', async ({ page }, testInfo) => {
  await blockExternalRequests(page);
  const { consoleErrors, pageErrors } = captureRuntimeErrors(page);

  const audit: {
    routesVerified: string[];
    transitionMs: Record<string, number>;
    demoHeightDeltaPx: Record<string, number>;
    inlineStyleCounts: Record<string, number>;
  } = {
    routesVerified: [],
    transitionMs: {},
    demoHeightDeltaPx: {},
    inlineStyleCounts: {},
  };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await settle(page);

  expect(await page.title()).toContain('ReleaseKit');
  await expect(page.locator('#lp-services')).toHaveCount(0);
  await expect(page.locator('a[href*="releasekit.example.com/app"]')).toHaveCount(0);

  const rootShellText = (await page.locator('.lp').textContent()) ?? '';
  await expect(page.locator('.lp-header .brand')).toHaveText('ReleaseKit');
  await expect(page.locator('.lp-header__services').getByRole('link', { name: 'エラー監視' })).toBeVisible();
  expect(rootShellText).not.toMatch(/クリップ(?!ボード)|(?:account|li1|banner|logset|clip)\.arito(?!\.group)/);
  await page.screenshot({ path: testInfo.outputPath('releasekit-lp.png') });
  expect(rootShellText).not.toContain('`');
  for (const term of DEVELOPER_ONLY_TERMS) {
    expect(rootShellText, `Root LP shell leaked "${term}"`).not.toContain(term);
  }

  await expect(page.locator('main > section')).toHaveCount(5);
  await expect(page.locator('.lp-report')).toContainText('峠の地図の画像が読み込めず、会話の途中で停止しました');
  await expect(page.locator('.lp-report')).toContainText('第3章・氷の分岐シーンで停止');
  await expect(page.locator('.lp-report')).toContainText('10回 · 8端末');
  await expect(page.locator('.lp-report code')).toHaveCount(0);
  await expect(page.locator('a[href="/tokushoho"]')).toHaveCount(0);
  const cards = page.locator('.lp-bento article');
  await expect(cards).toHaveCount(4);
  const widths = await cards.evaluateAll(items => items.map(el => el.clientWidth));
  expect(widths[0]).toBeGreaterThan(widths[1]!);
  expect(widths[2]).toBeLessThan(widths[3]!);
  for (const { route } of SERVICE_LP_EXPECTATIONS) {
    await expect(page.locator(`main section a[href="${route}"]`)).toBeVisible();
  }

  audit.inlineStyleCounts['/'] = await page.locator('.lp [style]').count();
  expect(audit.inlineStyleCounts['/']).toBe(0);
  audit.routesVerified.push('/');

  const bannerStart = Date.now();
  await page.locator('.lp-bento a[href="/banner"]').click();
  await expect(page).toHaveURL(/\/banner$/);
  await expect(page.locator('.lp-hero h1')).toBeVisible();
  audit.transitionMs['root->banner'] = Date.now() - bannerStart;
  expect(audit.transitionMs['root->banner']).toBeLessThan(1_000);
  const deepLinkStart = Date.now();
  await page.goto('/banner#episode-circle-broadcast');
  await expect(page).toHaveURL(/\/banner#episode-circle-broadcast$/);
  const bannerHeroDemo = page.locator('.lp-hero').getByRole('region');
  await expect(bannerHeroDemo.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  audit.transitionMs['banner->#episode-circle-broadcast'] = Date.now() - deepLinkStart;
  expect(audit.transitionMs['banner->#episode-circle-broadcast']).toBeLessThan(1_000);
  const focusedId = await page.evaluate(() => document.activeElement?.id ?? '');
  expect(focusedId).toBe('episode-circle-broadcast');
  const targetTop = await page.locator('#episode-circle-broadcast').evaluate((el) => el.getBoundingClientRect().top);
  const headerBottom = await page.locator('.lp-header').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(targetTop).toBeGreaterThanOrEqual(headerBottom - 2);

  for (const spec of SERVICE_LP_EXPECTATIONS) {
    const navStart = Date.now();
    await page.goto(spec.route, { waitUntil: 'domcontentloaded' });
    await settle(page);
    audit.transitionMs[spec.route] = Date.now() - navStart;
    expect(audit.transitionMs[spec.route]).toBeLessThan(2_500);
    expect(await page.title()).toContain(spec.name);

    await expect(page.locator('a[href*="releasekit.example.com/app"]')).toHaveCount(0);

    const encodedNext = encodeURIComponent(spec.appPath);
    await expect(page.locator(`.lp-header a[href="/register?next=${encodedNext}"]`)).toBeVisible();
    await expect(page.locator(`.lp-header a[href="/login?next=${encodedNext}"]`)).toBeVisible();
    await expect(page.locator(`.lp-hero a[href="/register?next=${encodedNext}"]`)).toBeVisible();
    await expect(page.locator(`.lp-hero a[href="/login?next=${encodedNext}"]`)).toBeVisible();

    const defaultShellText = (await page.locator('.lp').textContent()) ?? '';
    expect(defaultShellText).not.toContain('`');
    for (const term of DEVELOPER_ONLY_TERMS) {
      expect(defaultShellText, `${spec.route} default shell leaked "${term}"`).not.toContain(term);
    }

    const episodes = page.locator('ol.lp-episodes > li');
    await expect(episodes).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      await expect(episodes.nth(i).locator('.lp-pair__pane--pain h3')).toBeVisible();
      await expect(episodes.nth(i).locator('.lp-pair__pane--solve h3')).toBeVisible();
    }

    if (spec.guidePath) {
      await expect(page.locator(`main a[href="${spec.guidePath}"]`)).toBeVisible();
    }
    if (spec.route === '/clip') {
      await expect(page.locator('#lp-guide')).toBeVisible();
      await expect(page.locator('main')).toContainText('AI に導入をまかせる');
    }

    const heroDemo = page.locator('.lp-hero').getByRole('region');
    const demoTabs = heroDemo.getByRole('tab');
    await expect(demoTabs).toHaveCount(3);

    const heights: number[] = [];
    for (let stageIdx = 0; stageIdx < 3; stageIdx++) {
      await demoTabs.nth(stageIdx).click();
      await expect(demoTabs.nth(stageIdx)).toHaveAttribute('aria-selected', 'true');
      heights.push(await heroDemo.evaluate((el) => el.getBoundingClientRect().height));
    }
    const heightDelta = Math.max(...heights) - Math.min(...heights);
    audit.demoHeightDeltaPx[`${spec.route}@1440`] = Number(heightDelta.toFixed(2));
    expect(heightDelta, `${spec.route} demo shifted height at 1440px`).toBeLessThanOrEqual(1);

    await demoTabs.nth(2).focus();
    await page.keyboard.press('Home');
    await expect(demoTabs.nth(0)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(demoTabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('End');
    await expect(demoTabs.nth(2)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft');
    await expect(demoTabs.nth(1)).toHaveAttribute('aria-selected', 'true');

    const previewStart = Date.now();
    await episodes.nth(0).getByRole('button', { name: '上のプレビューで表示' }).click();
    await expect(demoTabs.nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect(demoTabs.nth(0)).toBeFocused();
    await expect(episodes.nth(0).getByText('プレビュー表示中')).toBeVisible();
    audit.transitionMs[`${spec.route}:episode-preview`] = Date.now() - previewStart;
    expect(audit.transitionMs[`${spec.route}:episode-preview`]).toBeLessThan(1_000);

    await expect(page.locator('section[aria-labelledby="lp-others"] li')).toHaveCount(3);
    await expect(page.locator('#lp-guide')).toHaveText('導入はノーコードの 3 ステップ');
    await expect(page.locator('main pre code')).toHaveCount(0);
    await expect(page.locator('a[href="/tokushoho"]')).toHaveCount(0);

    audit.inlineStyleCounts[spec.route] = await page.locator('.lp [style]').count();
    expect(audit.inlineStyleCounts[spec.route]).toBe(0);

    audit.routesVerified.push(spec.route);
  }

  await page.evaluate(() => {
    window.localStorage.setItem('arito:theme', 'light');
    document.documentElement.dataset.theme = 'light';
  });
  await page.locator('.lp-hero a[href="/login?next=%2Fapp%2Fclip"]').click();
  await expect(page).toHaveURL(/\/login\?next=%2Fapp%2Fclip$/);
  await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
  expect(await page.title()).toBe('ReleaseKit');
  expect(await page.evaluate(() => window.localStorage.getItem('arito:theme'))).toBe('light');

  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/li1', { waitUntil: 'domcontentloaded' });
  await settle(page);
  await page.mouse.move(0, 0);
  const autoTabs = page.locator('.lp-hero').getByRole('region').getByRole('tab');
  await expect(autoTabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.clock.fastForward(3_900);
  await expect(autoTabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.clock.fastForward(3_900);
  await expect(autoTabs.nth(2)).toHaveAttribute('aria-selected', 'true');

  await page.locator('.lp-hero').getByRole('region').hover();
  await page.clock.fastForward(4_500);
  await expect(autoTabs.nth(2)).toHaveAttribute('aria-selected', 'true');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/li1', { waitUntil: 'domcontentloaded' });
  await settle(page);
  await page.mouse.move(0, 0);
  const reducedTabs = page.locator('.lp-hero').getByRole('region').getByRole('tab');
  await expect(reducedTabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  expect(await reducedTabs.nth(0).evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
  await page.clock.fastForward(4_500);
  await expect(reducedTabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/terms', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.lp-header')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'サービス切り替え' })).toHaveCount(0);
  audit.inlineStyleCounts['/terms'] = await page.locator('.lp [style]').count();
  expect(audit.inlineStyleCounts['/terms']).toBe(0);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/terms', { waitUntil: 'domcontentloaded' });
  await page.locator('.docs-toc-rail a[href="#section-2"]').click();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('section-2');

  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto('/docs/integrations', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('navigation', { name: 'サービス切り替え' })).toHaveCount(0);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);

  writeFileSync(testInfo.outputPath('lp-user-stories-audit.json'), JSON.stringify(audit, null, 2));
});

test('公開LP全ルートのダーク/ライト・1440/768/390/320pxレスポンシブ幾何・開発者タブ折返し・44pxタッチターゲット・ゼロCLSを検証', async ({ page }, testInfo) => {
  await blockExternalRequests(page);
  const { consoleErrors, pageErrors } = captureRuntimeErrors(page);

  const responsiveAudit: {
    demoHeightDeltaPx: Record<string, number>;
    viewportChecks: Array<{
      route: string;
      theme: 'light' | 'dark';
      width: number;
      scrollWidth: number;
      innerWidth: number;
      minHitHeightPx: number;
    }>;
  } = {
    demoHeightDeltaPx: {},
    viewportChecks: [],
  };

  for (const route of ['/', '/li1', '/banner', '/logset', '/clip'] as const) {
    await page.setViewportSize({ width: 1440, height: 844 });
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await settle(page);

    await expect(page.locator('main')).not.toContainText(/これを課題に感じてない|これで解決できるよ|これまでは|これからは|場面\s*[1-4１-４]/);
    for (const width of [1440, 768, 390, 320] as const) {
      await page.setViewportSize({ width, height: 844 });

      if (width <= 1020) {
        await expect(page.getByRole('navigation', { name: 'サービス切り替え' })).toBeVisible();
      } else {
        await expect(page.getByRole('navigation', { name: 'サービス切り替え' })).toBeHidden();
      }

      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((mode) => {
          document.documentElement.dataset.theme = mode;
        }, theme);

        const metrics = await page.evaluate((vw) => {
          const scrollWidth = document.documentElement.scrollWidth;
          const innerWidth = window.innerWidth;
          const controls = Array.from(
            document.querySelectorAll<HTMLElement>(
              '.lp-header a, .lp-service-strip a, .lp-footer a, .lp-footer .feedback-link, main a, main button, main [role="tab"], main summary',
            ),
          ).filter((el) => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          });
          let minHitHeightPx = Infinity;
          let maxRightOverflowPx = 0;
          for (const el of controls) {
            const rect = el.getBoundingClientRect();
            if (rect.height < minHitHeightPx) minHitHeightPx = rect.height;
            if (rect.right - vw > maxRightOverflowPx) maxRightOverflowPx = rect.right - vw;
          }
          return {
            scrollWidth,
            innerWidth,
            minHitHeightPx: minHitHeightPx === Infinity ? 44 : Math.round(minHitHeightPx),
            maxRightOverflowPx: Math.round(maxRightOverflowPx),
          };
        }, width);

        expect(metrics.scrollWidth, `${route} (${theme}, ${width}px) overflowed horizontally`).toBeLessThanOrEqual(metrics.innerWidth);
        expect(metrics.maxRightOverflowPx, `${route} (${theme}, ${width}px) clipped a control`).toBeLessThanOrEqual(1);
        expect(metrics.minHitHeightPx, `${route} (${theme}, ${width}px) had <44px touch target`).toBeGreaterThanOrEqual(44);

        responsiveAudit.viewportChecks.push({
          route,
          theme,
          width,
          scrollWidth: metrics.scrollWidth,
          innerWidth: metrics.innerWidth,
          minHitHeightPx: metrics.minHitHeightPx,
        });
      }

      if (route !== '/' && width <= 768) {
        const targetDemo = page.locator('.lp-hero').getByRole('region');
        const demoTabs = targetDemo.getByRole('tab');
        const mobileHeights: number[] = [];
        for (let stageIdx = 0; stageIdx < 3; stageIdx++) {
          await demoTabs.nth(stageIdx).click();
          mobileHeights.push(await targetDemo.evaluate((el) => el.getBoundingClientRect().height));
        }
        const delta = Math.max(...mobileHeights) - Math.min(...mobileHeights);
        responsiveAudit.demoHeightDeltaPx[`${route}@${width}`] = Number(delta.toFixed(2));
        expect(delta, `${route} demo shifted height at ${width}px`).toBeLessThanOrEqual(1);
      }
    }
  }

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);

  writeFileSync(testInfo.outputPath('lp-responsive-audit.json'), JSON.stringify(responsiveAudit, null, 2));
});

test('村長との会話で記録が変わり、匿名化したエラーと印刷用QRを確認できる', async ({ page }) => {
  await blockExternalRequests(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const record = page.locator('.lp-record');
  await page.getByRole('button', { name: 'いいえ', exact: true }).click();
  await expect(record).toContainText('イベント #18');
  await expect(record).toContainText('宿屋の画像');
  await page.getByRole('button', { name: 'はい', exact: true }).click();
  await expect(record).toContainText('イベント #12');
  await expect(record).toContainText('峠の地図の画像が見つかりません');

  for (const route of ['/', '/clip', '/li1']) {
    if (route !== '/') await page.goto(route);
    if (route !== '/li1') {
      const report = route === '/' ? page.locator('.lp-report') : page.getByRole('tabpanel').filter({ hasText: '峠の地図の画像が読み込めず停止しました' });
      await expect(report).toContainText('個人情報は');
      await expect(report).toContainText('雪原の村 · イベント #12');
    }
    if (route !== '/clip') {
      const qr = page.getByRole('img', { name: /印刷用 QR コード/ });
      await expect(qr.locator('path')).toBeVisible();
      await expect(page.getByText('印刷用 QR コードをそのまま保存', { exact: true })).toBeVisible();
    }
  }
});

function events(page: Page, name: string) {
  return page.evaluate(eventName => {
    const dataLayer: IArguments[] = Reflect.get(window, 'dataLayer');
    return dataLayer.filter(row => row[0] === 'event' && row[1] === eventName).map(row => row[2]);
  }, name);
}

test('登録ボタンの計測はページと配置だけを送る', async ({ page }) => {
  await blockExternalRequests(page);
  for (const surface of ['root', 'li1', 'banner', 'logset', 'clip']) {
    for (const placement of ['hero', 'footer']) {
      await page.goto(surface === 'root' ? '/' : '/' + surface);
      const section = placement === 'hero' ? '.lp-hero' : '.lp-cta';
      await page.locator(section + ' a[href^="/register"]').click();
      await expect(page).toHaveURL(/\/register/);
      expect(await events(page, 'lp_cta_click')).toEqual([{ surface, placement }]);
    }
  }
});

test('仮想パスキーと登録APIの成功応答で登録完了を記録する', async ({ page }) => {
  await blockExternalRequests(page);
  await attachVirtualAuthenticator(page);
  await page.route('**/auth/passkey/registration/options', route => route.fulfill({ json: { data: {
    challenge: 'YWJjZGVmZ2hpamtsbW5vcA', rp: { name: 'ReleaseKit', id: 'localhost' },
    user: { id: 'dXNlcg', name: 'test', displayName: 'test' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  } } }));
  await page.route('**/auth/passkey/registration/verify', route => route.fulfill({ json: { data: { userId: 'test', redirectTo: '/' } } }));
  await page.goto('/register/passkey');
  await page.getByPlaceholder('山田 花子').fill('テスト');
  expect(await events(page, 'registration_complete')).toEqual([]);
  await page.getByRole('button', { name: 'この端末で作成' }).click();
  await page.waitForURL('/');
  await expect.poll(() => events(page, 'registration_complete')).toEqual([{ method: 'passkey' }]);
  await page.reload();
  expect(await events(page, 'registration_complete')).toEqual([]);
});

test('初回リンクの作成成功をURLなしで記録する', async ({ page, account }) => {
  expect(account.circleId).toBeTruthy();
  await page.locator('.sidebar a[href^="/app/links"]').first().click();
  await page.getByRole('button', { name: 'リンクを作成' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/リンク先 URL/).fill('https://example.com/private');
  expect(await events(page, 'link_created')).toEqual([]);
  await dialog.getByRole('button', { name: '作成', exact: true }).click();
  await expect.poll(() => events(page, 'link_created')).toEqual([{ is_first: true }]);
});
