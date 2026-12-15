import { writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';

const SERVICE_LP_EXPECTATIONS = [
  {
    route: '/li1',
    name: 'リンク',
    appPath: '/app/links',
    guidePath: '/docs/links/embed-guide',
    devDocPath: '/docs/integrations/li1-mcp',
    hasCodeTabs: false,
  },
  {
    route: '/banner',
    name: 'バナー',
    appPath: '/app/banners',
    guidePath: null,
    devDocPath: '/docs/integrations/banner-public-json',
    hasCodeTabs: true,
  },
  {
    route: '/logset',
    name: '更新履歴',
    appPath: '/app/changelogs',
    guidePath: '/docs/changelogs/guide',
    devDocPath: '/docs/changelogs/guide#developer',
    hasCodeTabs: true,
  },
  {
    route: '/clip',
    name: 'エラー監視',
    appPath: '/app/clip',
    guidePath: null,
    devDocPath: '/docs/integrations/codex-mcp',
    hasCodeTabs: false,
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

test('公開LPの対構造ストーリー・同期デモ巡回と停止・キーボード操作・段階的開示・テーマ保持・CSPを検証', async ({ page }, testInfo) => {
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

  const rootArticles = page.locator('main article[id^="story-"]');
  await expect(rootArticles).toHaveCount(4);
  for (let i = 0; i < 4; i++) {
    const chapter = rootArticles.nth(i);
    await expect(chapter.locator('.lp-pair__pane--pain h4')).toBeVisible();
    await expect(chapter.locator('.lp-pair__pane--solve h4')).toBeVisible();
    const demoRegion = chapter.getByRole('region');
    const demoTabs = demoRegion.getByRole('tab');
    await expect(demoTabs).toHaveCount(3);
  }

  const li1Chapter = page.locator('#story-li1');
  const li1InitialQuestion = await li1Chapter.locator('.lp-pair__pane--pain h4').textContent();
  const li1DemoRegion = li1Chapter.getByRole('region');
  const li1RootTabs = li1DemoRegion.getByRole('tab');
  const rootDemoHeights: number[] = [];
  for (let idx = 0; idx < 3; idx++) {
    await li1RootTabs.nth(idx).click();
    rootDemoHeights.push(await li1DemoRegion.evaluate((el) => el.getBoundingClientRect().height));
  }
  await li1RootTabs.nth(1).click();
  const li1SecondQuestion = await li1Chapter.locator('.lp-pair__pane--pain h4').textContent();
  expect(li1SecondQuestion).not.toBe(li1InitialQuestion);
  const rootDelta = Math.max(...rootDemoHeights) - Math.min(...rootDemoHeights);
  audit.demoHeightDeltaPx['/@1440'] = Number(rootDelta.toFixed(2));
  expect(rootDelta).toBeLessThanOrEqual(1);

  const foundationItems = page.locator('section[aria-labelledby="lp-foundation"] li');
  await expect(foundationItems).toHaveCount(4);

  await page.locator('a[href="#story-clip"]').first().click();
  const clipChapterTop = await page.locator('#story-clip').evaluate((el) => el.getBoundingClientRect().top);
  expect(clipChapterTop).toBeLessThan(260);

  audit.inlineStyleCounts['/'] = await page.locator('.lp [style]').count();
  expect(audit.inlineStyleCounts['/']).toBe(0);
  audit.routesVerified.push('/');

  const deepLinkStart = Date.now();
  await page.locator('a[href="/banner#episode-circle-broadcast"]').click();
  await expect(page).toHaveURL(/\/banner#episode-circle-broadcast$/);
  const bannerHeroDemo = page.locator('.lp-hero').getByRole('region');
  await expect(bannerHeroDemo.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  audit.transitionMs['root->banner#episode-circle-broadcast'] = Date.now() - deepLinkStart;
  expect(audit.transitionMs['root->banner#episode-circle-broadcast']).toBeLessThan(1_000);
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

    const guideTablist = page.getByRole('tablist', { name: '導入方法の切り替え' });
    const nocodeTab = guideTablist.getByRole('tab', { name: 'そのまま使う（ノーコード）', exact: true });
    const devTab = guideTablist.getByRole('tab', { name: '開発者向け', exact: true });
    const devStart = Date.now();
    await nocodeTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(devTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#lp-guide')).toHaveText('開発者向けの連携仕様');
    await expect(page.locator(`main a[href="${spec.devDocPath}"]`)).toBeVisible();
    audit.transitionMs[`${spec.route}:developer-tab`] = Date.now() - devStart;
    expect(audit.transitionMs[`${spec.route}:developer-tab`]).toBeLessThan(1_000);

    if (spec.hasCodeTabs) {
      const jsTab = page.getByRole('tab', { name: 'JavaScript', exact: true });
      await jsTab.click();
      await expect(jsTab).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('main pre:not([hidden]) code')).toContainText('await fetch(');
    }

    audit.inlineStyleCounts[spec.route] = await page.locator('.lp [style]').count();
    expect(audit.inlineStyleCounts[spec.route]).toBe(0);

    await nocodeTab.click();
    await expect(page.locator('#lp-guide')).toHaveText('導入はノーコードの 3 ステップ');
    const restoredText = (await page.locator('.lp').textContent()) ?? '';
    for (const term of DEVELOPER_ONLY_TERMS) {
      expect(restoredText, `${spec.route} retained "${term}" after returning to nocode tab`).not.toContain(term);
    }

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
              '.lp-header a, .lp-service-strip a, .lp-footer a, .lp-footer .feedback-link, main a:not(.link), main button, main [role="tab"], main summary',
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
        if (width <= 820) {
          expect(metrics.minHitHeightPx, `${route} (${theme}, ${width}px) had <44px touch target`).toBeGreaterThanOrEqual(44);
        }

        responsiveAudit.viewportChecks.push({
          route,
          theme,
          width,
          scrollWidth: metrics.scrollWidth,
          innerWidth: metrics.innerWidth,
          minHitHeightPx: metrics.minHitHeightPx,
        });
      }

      if (width === 768 || width === 390 || width === 320) {
        const targetDemo = route === '/'
          ? page.locator('#story-banner').getByRole('region')
          : page.locator('.lp-hero').getByRole('region');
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

      if (route !== '/' && width === 320) {
        const guideTablist = page.getByRole('tablist', { name: '導入方法の切り替え' });
        await guideTablist.getByRole('tab', { name: '開発者向け', exact: true }).click();
        const devOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(devOverflow, `${route} developer tab overflowed at 320px`).toBeLessThanOrEqual(0);
        await guideTablist.getByRole('tab', { name: 'そのまま使う（ノーコード）', exact: true }).click();
      }
    }
  }

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);

  writeFileSync(testInfo.outputPath('lp-responsive-audit.json'), JSON.stringify(responsiveAudit, null, 2));
});
