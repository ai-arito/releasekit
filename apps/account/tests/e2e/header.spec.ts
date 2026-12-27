import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
}

function parseRgb(value: string): number[] {
  return value.match(/\d+(?:\.\d+)?/g)!.slice(0, 3).map(Number);
}

function contrast(a: number[], b: number[]): number {
  const luminance = (channels: number[]) => {
    const [r, g, bl] = channels.map(channel => {
      const value = channel! / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

async function shellMetrics(page: Page) {
  return page.evaluate(() => {
    const topbar = document.querySelector<HTMLElement>('.topbar');
    const sidebar = document.querySelector<HTMLElement>('.sidebar');
    const main = document.querySelector<HTMLElement>('.main');
    const inner = document.querySelector<HTMLElement>('.main__inner');
    const items = [...document.querySelectorAll<HTMLElement>('.wtabs--sidebar .wtabs__item')];
    const box = (element: Element | null) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, width: rect.width, height: rect.height };
    };
    return {
      topbar: box(topbar),
      sidebar: box(sidebar),
      main: box(main),
      inner: box(inner),
      items: items.map(item => {
        const rect = item.getBoundingClientRect();
        return {
          text: item.textContent?.trim() ?? '',
          width: rect.width,
          height: rect.height,
          current: item.getAttribute('aria-current'),
        };
      }),
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
}

test('統合サイドバー・上部バー・モバイル下部バー: 1440/958/375 の実測', async ({ page, account }, info) => {
  const route = `/app/circles/${account.circleId}/works/${account.workId}`;

  for (const width of [1440, 958] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'UI 検証作品', exact: true })).toBeVisible();
    await settle(page);
    await expect(page.locator('.sidebar .brand')).toHaveText('ReleaseKit');
    await expect(page).toHaveTitle(/ \| ReleaseKit$/);
    const metrics = await shellMetrics(page);
    expect(metrics.topbar?.height).toBe(48);
    expect(Math.round(metrics.sidebar?.width ?? 0)).toBe(244);
    expect(metrics.items).toHaveLength(5);
    expect(metrics.items.map(item => item.text)).toEqual(['作品ホーム', 'リンク', 'バナー', '更新履歴', 'エラー監視']);
    for (const item of metrics.items) {
      expect(item.height).toBeGreaterThanOrEqual(36);
    }
    if (width === 1440 && metrics.main && metrics.inner) {
      const leftGap = metrics.inner.left - metrics.main.left;
      const rightGap = metrics.main.right - metrics.inner.right;
      expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(2);
    }
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
    const file = info.outputPath(`shell-${width}.png`);
    await page.screenshot({ path: file });
    await info.attach(`shell-${width}`, { path: file, contentType: 'image/png' });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  const collapseBtn = page.getByRole('button', { name: 'サイドバーを折りたたむ', exact: true });
  await collapseBtn.click();
  await expect(page.locator('.app')).toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await page.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(60);
  await page.keyboard.press('[');
  await expect(page.locator('.app')).not.toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await page.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(244);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'UI 検証作品', exact: true })).toBeVisible();
  await settle(page);
  const mobile = await page.evaluate(() => {
    const head = document.querySelector<HTMLElement>('.mhead')!.getBoundingClientRect();
    const bottom = document.querySelector<HTMLElement>('.wtabs--mobile')!.getBoundingClientRect();
    return {
      headHeight: head.height,
      bottomHeight: bottom.height,
      bottomCount: document.querySelectorAll('.wtabs--mobile .wtabs__item').length,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(mobile.headHeight).toBe(56);
  expect(mobile.bottomHeight).toBeGreaterThanOrEqual(52);
  expect(mobile.bottomCount).toBe(5);
  expect(mobile.scrollWidth).toBeLessThanOrEqual(mobile.innerWidth);
  const mobileFile = info.outputPath('shell-375.png');
  await page.screenshot({ path: mobileFile });
  await info.attach('shell-375', { path: mobileFile, contentType: 'image/png' });

  const trigger = page.getByRole('button', { name: 'メニューを開く', exact: true });
  await trigger.click();
  const drawer = page.locator('.sidebar');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('.wtabs--sidebar')).toHaveCount(0);
  await expect(drawer.getByRole('link', { name: '作品一覧', exact: true })).toBeVisible();
  await expect(drawer.locator('.sidefoot button[aria-label="アカウントメニュー"]')).toBeVisible();
  await expect(drawer.locator('.sidefoot a:visible')).toHaveCount(0);
  const drawerFile = info.outputPath('drawer-375.png');
  await page.screenshot({ path: drawerFile });
  await info.attach('drawer-375', { path: drawerFile, contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await expect(page.locator('.app')).not.toHaveClass(/is-drawer/);
  await expect(drawer).toHaveAttribute('aria-hidden', 'true');
  await expect(trigger).toBeFocused();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(route, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'UI 検証作品', exact: true })).toBeVisible();
  const sidefoot = page.locator('.sidefoot');
  await expect(sidefoot.locator('a:visible')).toHaveCount(0);
  await expect(sidefoot.locator('button:visible')).toHaveCount(1);
  await sidefoot.locator('button[aria-label="アカウントメニュー"]:visible').click();
  const menu = page.getByRole('dialog', { name: 'アカウントメニュー' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('link', { name: 'サポート', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: '利用規約', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'プライバシー', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: '特定商取引法に基づく表記', exact: true })).toHaveCount(0);
  const docsToggle = menu.getByRole('button', { name: 'ガイド', exact: true });
  await expect(docsToggle).toHaveAttribute('aria-expanded', 'false');
  await docsToggle.click();
  await expect(docsToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('link', { name: 'AI 検索について', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: 'API 連携ガイド', exact: true })).toHaveCount(0);
  const menuFile = info.outputPath('account-menu-1440.png');
  await page.screenshot({ path: menuFile });
  await info.attach('account-menu-1440', { path: menuFile, contentType: 'image/png' });
  await docsToggle.click();
  await expect(docsToggle).toHaveAttribute('aria-expanded', 'false');
  await page.waitForTimeout(300);

  const a11y = await page.evaluate(() => ({
    buttonLiveRegions: document.querySelectorAll('button [aria-live="polite"], a.btn [aria-live="polite"]').length,
    focusableAvatars: document.querySelectorAll('[role="img"][aria-hidden="true"][tabindex]').length,
  }));
  expect(a11y.buttonLiveRegions).toBe(0);
  expect(a11y.focusableAvatars).toBe(0);

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(300);
  const segment = await menu.evaluate(element => {
    const items = [...element.querySelectorAll<HTMLElement>('.astryx-segmented-control-item')];
    const item = items.find(candidate => candidate.getAttribute('aria-checked') !== 'true') ?? items[0];
    if (!item) return null;
    const layers: Array<{ rgb: number[]; alpha: number }> = [];
    for (let node: Element | null = item; node; node = node.parentElement) {
      const parts = (getComputedStyle(node).backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
      if (parts.length < 3) continue;
      const alpha = parts.length > 3 ? parts[3]! : 1;
      if (alpha === 0) continue;
      layers.push({ rgb: parts.slice(0, 3), alpha });
      if (alpha === 1) break;
    }
    let base = [255, 255, 255];
    for (let index = layers.length - 1; index >= 0; index -= 1) {
      const { rgb, alpha } = layers[index]!;
      base = rgb.map((channel, key) => channel * alpha + base[key]! * (1 - alpha));
    }
    return { color: getComputedStyle(item).color, background: `rgb(${base.map(Math.round).join(', ')})` };
  });
  expect(segment).not.toBeNull();
  const ratio = contrast(parseRgb(segment!.color), parseRgb(segment!.background!));
  expect(ratio).toBeGreaterThanOrEqual(4.5);
});
