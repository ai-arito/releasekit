import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { isSafeExtraNavHref, safeExtraNavHref } from '../../../../packages/ui/src/extra-nav-href';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

let server: Server | null = null;
let galleryUrl = '';

test.beforeAll(async () => {
  const outDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results', 'ui-example-dist');
  const viteRoot = path.dirname(createRequire(import.meta.url).resolve('vite/package.json'));
  const viteBin = path.join(viteRoot, 'bin/vite.js');
  execFileSync(process.execPath, [viteBin, 'build', '--config', 'examples/ui/vite.config.ts', '--outDir', outDir], {
    stdio: 'pipe',
  });

  server = createServer((req, res) => {
    const reqPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    const filePath = path.resolve(outDir, relPath);
    if (!filePath.startsWith(outDir)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    try {
      const content = readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
      res.end(content);
    } catch {
      res.writeHead(404).end('Not Found');
    }
  });

  await new Promise<void>((resolve) => {
    server!.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind local UI gallery server');
  }
  galleryUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (!server) return;
  await new Promise<void>((resolve) => server!.close(() => resolve()));
});

test('safeExtraNavHref permits only safe https URLs and single-slash relative paths', () => {
  expect(safeExtraNavHref('/extra/tasks')).toBe('/extra/tasks');
  expect(safeExtraNavHref('  /extra/tasks?view=1#top  ')).toBe('/extra/tasks?view=1#top');
  expect(safeExtraNavHref('https://example.com/app')).toBe('https://example.com/app');
  expect(isSafeExtraNavHref('/')).toBe(true);
  expect(safeExtraNavHref(null as unknown as string)).toBeNull();
  expect(safeExtraNavHref(undefined as unknown as string)).toBeNull();

  for (const unsafe of [
    '',
    '   ',
    'http://example.com/library',
    'http://localhost:8787/dashboard',
    'javascript:alert(1)',
    'JAVASCRIPT:void(0)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//evil.example/path',
    '/\\evil.example/path',
    'relative/path',
    '#hash-only',
  ]) {
    expect(safeExtraNavHref(unsafe), `Expected rejection for ${JSON.stringify(unsafe)}`).toBeNull();
    expect(isSafeExtraNavHref(unsafe), `Expected false for ${JSON.stringify(unsafe)}`).toBe(false);
  }
});

test('ExtraNavigation, defaultCollapsed, and productLabel work across desktop, collapsed, and mobile shells', async ({ page, browser }) => {
  // 1. Desktop expanded (parent active) in dark and light themes
  for (const theme of ['dark', 'light'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${galleryUrl}/?shell=header&extraNav=parent&theme=${theme}`, { waitUntil: 'domcontentloaded' });
    const extraNav = page.locator('.sidebar .extra-nav');
    await expect(extraNav).toBeVisible();

    const structure = await page.evaluate(() => {
      const body = document.querySelector('.sidebar .navpanel__body');
      const children = body ? [...body.children] : [];
      const wtabsIdx = children.findIndex((el) => el.classList.contains('wtabs--sidebar'));
      const extraIdx = children.findIndex((el) => el.classList.contains('extra-nav'));
      const sidefoot = document.querySelector('.sidebar .sidefoot');
      const items = [...document.querySelectorAll<HTMLElement>('.sidebar .extra-nav__item')];
      const hrefs = [...document.querySelectorAll<HTMLAnchorElement>('.sidebar .extra-nav a')].map((a) => a.getAttribute('href') ?? '');
      const headings = [...document.querySelectorAll<HTMLElement>('.sidebar .extra-nav__heading')].map((el) => el.textContent?.trim() ?? '');
      return {
        wtabsIdx,
        extraIdx,
        hasSidefootAfterBody: Boolean(sidefoot && body && (body.compareDocumentPosition(sidefoot) & Node.DOCUMENT_POSITION_FOLLOWING)),
        itemCount: items.length,
        minItemHeight: Math.min(...items.map((el) => el.getBoundingClientRect().height)),
        hrefs,
        headings,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        brandText: document.querySelector('.sidebar .brand')?.textContent?.trim() ?? '',
      };
    });

    expect(structure.wtabsIdx).toBeGreaterThanOrEqual(0);
    expect(structure.extraIdx).toBeGreaterThan(structure.wtabsIdx);
    expect(structure.hasSidefootAfterBody).toBe(true);
    expect(structure.itemCount).toBe(7);
    expect(structure.minItemHeight).toBeGreaterThanOrEqual(36);
    expect(structure.headings).toEqual(['Extra', 'Section Two']);
    expect(structure.hrefs.some((href) => href.startsWith('http://') || href.startsWith('javascript:') || href.startsWith('data:') || href.startsWith('//'))).toBe(false);
    expect(structure.scrollWidth).toBeLessThanOrEqual(structure.innerWidth);
    expect(structure.brandText).toBe('ReleaseKit');

    // Active parent shows .is-current + aria-current="page" and expanded children; inactive item's children stay collapsed
    const tasksLink = extraNav.getByRole('link', { name: 'Tasks', exact: true });
    await expect(tasksLink).toHaveClass(/is-current/);
    await expect(tasksLink).toHaveAttribute('aria-current', 'page');
    await expect(extraNav.getByRole('link', { name: 'All Tasks', exact: true })).toBeVisible();
    await expect(extraNav.getByRole('link', { name: 'Recurring', exact: true })).toBeVisible();
    await expect(extraNav.getByRole('link', { name: 'Sub Tool', exact: true })).toHaveCount(0);
  }

  // 2. Active child marks parent .is-parent without aria-current and marks child .is-current + aria-current="page"
  await page.goto(`${galleryUrl}/?shell=header&extraNav=child`, { waitUntil: 'domcontentloaded' });
  const extraNavChildMode = page.locator('.sidebar .extra-nav');
  const parentLink = extraNavChildMode.getByRole('link', { name: 'Tasks', exact: true });
  const activeChildLink = extraNavChildMode.getByRole('link', { name: 'Recurring', exact: true });
  await expect(parentLink).toHaveClass(/is-parent/);
  await expect(parentLink).not.toHaveClass(/is-current/);
  await expect(parentLink).not.toHaveAttribute('aria-current', 'page');
  await expect(activeChildLink).toHaveClass(/is-current/);
  await expect(activeChildLink).toHaveAttribute('aria-current', 'page');

  // 3. Collapsed desktop sidebar hides labels/children, sizes items 40x40, and shows Tooltip on hover/focus
  await page.getByRole('button', { name: 'サイドバーを折りたたむ', exact: true }).click();
  await expect(page.locator('.app')).toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await page.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(60);
  await expect(page.locator('.sidebar .extra-nav__heading').first()).not.toBeVisible();
  await expect(page.locator('.sidebar .extra-nav__label').first()).not.toBeVisible();
  await expect(page.locator('.sidebar .extra-nav__sub')).not.toBeVisible();

  const collapsedFirstItem = extraNavChildMode.getByRole('link', { name: 'Workspace', exact: true });
  await expect(collapsedFirstItem).not.toHaveAttribute('title');
  const collapsedBox = await collapsedFirstItem.boundingBox();
  expect(Math.round(collapsedBox?.width ?? 0)).toBe(40);
  expect(Math.round(collapsedBox?.height ?? 0)).toBe(40);
  await collapsedFirstItem.hover();
  await expect(page.getByRole('tooltip', { name: 'Workspace' })).toBeVisible();

  // 4. defaultCollapsed respects fresh vs persisted localStorage
  const freshCollapsedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const freshPage = await freshCollapsedContext.newPage();
  await freshPage.goto(`${galleryUrl}/?shell=header&extraNav=parent&defaultCollapsed=1`, { waitUntil: 'domcontentloaded' });
  await expect(freshPage.locator('.app')).toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await freshPage.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(60);
  await freshCollapsedContext.close();

  const overrideExpandedContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await overrideExpandedContext.addInitScript(() => {
    window.localStorage.setItem('arito:sidebar-collapsed', '0');
  });
  const overridePage = await overrideExpandedContext.newPage();
  await overridePage.goto(`${galleryUrl}/?shell=header&extraNav=parent&defaultCollapsed=1&productLabel=Demo+Suite`, { waitUntil: 'domcontentloaded' });
  await expect(overridePage.locator('.app')).not.toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await overridePage.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(244);
  await expect(overridePage.locator('.sidebar .brand')).toHaveText('Demo Suite');
  expect(await overridePage.title()).toContain('Demo Suite');
  await overrideExpandedContext.close();

  // 5. Mobile (<820px) keeps 5-item bottom bar and renders ExtraNavigation in slide-over drawer with >=44px targets
  const mobileContext = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const mobilePage = await mobileContext.newPage();
  await mobilePage.goto(`${galleryUrl}/?shell=header&extraNav=parent&defaultCollapsed=1&productLabel=Demo+Suite`, { waitUntil: 'domcontentloaded' });
  await expect(mobilePage.locator('.wtabs--mobile .wtabs__item')).toHaveCount(5);
  await expect(mobilePage.locator('.mhead__brand .brand')).toHaveAttribute('aria-label', 'Demo Suite');

  await mobilePage.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  const drawer = mobilePage.locator('.sidebar');
  await expect(drawer).toBeVisible();
  const drawerExtraNav = drawer.locator('.extra-nav');
  await expect(drawerExtraNav).toBeVisible();
  await expect(drawerExtraNav.getByRole('link', { name: 'Workspace', exact: true })).toBeVisible();
  const mobileHeights = await mobilePage.evaluate(() => ({
    minItemHeight: Math.min(...[...document.querySelectorAll<HTMLElement>('.sidebar .extra-nav a')].map((el) => el.getBoundingClientRect().height)),
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(mobileHeights.minItemHeight).toBeGreaterThanOrEqual(44);
  expect(mobileHeights.scrollWidth).toBeLessThanOrEqual(mobileHeights.innerWidth);
  await mobileContext.close();
});

test('SidebarSwitchButton renders at bottom of SidebarFooter across desktop, collapsed, and mobile shells', async ({ page, browser }) => {
  for (const theme of ['dark', 'light'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${galleryUrl}/?shell=header&footerSwitch=workspace&theme=${theme}`, { waitUntil: 'domcontentloaded' });
    const switchBtn = page.locator('.sidebar .sidefoot .sidefoot__switch');
    await expect(switchBtn).toBeVisible();
    await expect(switchBtn).toHaveAttribute('href', 'https://example.com/workspace');
    await expect(switchBtn).toContainText('Workspace へ切替');
    await expect(page.locator('.sidebar .extra-nav')).toHaveCount(0);

    const layout = await page.evaluate(() => {
      const sidefoot = document.querySelector('.sidebar .sidefoot');
      const me = sidefoot?.querySelector('.me');
      const sw = sidefoot?.querySelector('.sidefoot__switch');
      return {
        isLastChild: sidefoot?.lastElementChild === sw,
        followsMe: Boolean(me && sw && (me.compareDocumentPosition(sw) & Node.DOCUMENT_POSITION_FOLLOWING)),
        height: sw?.getBoundingClientRect().height ?? 0,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });
    expect(layout.isLastChild).toBe(true);
    expect(layout.followsMe).toBe(true);
    expect(layout.height).toBeGreaterThanOrEqual(36);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
  }

  // Collapsed desktop sidebar: 40x40 icon button + Tooltip
  await page.getByRole('button', { name: 'サイドバーを折りたたむ', exact: true }).click();
  await expect(page.locator('.app')).toHaveClass(/is-collapsed/);
  const collapsedSwitch = page.locator('.sidebar .sidefoot .sidefoot__switch');
  await expect(collapsedSwitch).toHaveAttribute('aria-label', 'Workspace へ切替');
  await expect(collapsedSwitch).not.toHaveAttribute('title');
  await expect(collapsedSwitch.locator('.sidefoot__switch-label')).not.toBeVisible();
  const box = await collapsedSwitch.boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(40);
  expect(Math.round(box?.height ?? 0)).toBe(40);
  await collapsedSwitch.hover();
  await expect(page.getByRole('tooltip', { name: 'Workspace へ切替' })).toBeVisible();

  // Mobile drawer (<820px): >=44px hit target, zero overflow
  const mobileCtx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const mobilePage = await mobileCtx.newPage();
  await mobilePage.goto(`${galleryUrl}/?shell=header&footerSwitch=account`, { waitUntil: 'domcontentloaded' });
  await mobilePage.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  const mobileSwitch = mobilePage.locator('.sidebar .sidefoot .sidefoot__switch');
  await expect(mobileSwitch).toBeVisible();
  await expect(mobileSwitch).toHaveAttribute('href', 'https://account.releasekit.example.com/');
  await expect(mobileSwitch).toContainText('ReleaseKit');
  const mobileBox = await mobileSwitch.boundingBox();
  expect(mobileBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  await mobileCtx.close();
});

test('AppShell autoCollapseSidebar auto-collapses without overwriting localStorage and restores user preference on route exit', async ({ browser }) => {
  // 1. Entering auto-collapse route from expanded state, toggling via `[` and button, leaving & re-entering
  const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx1.newPage();
  await page.goto(`${galleryUrl}/?shell=header&autoCollapseDemo=1`, { waitUntil: 'domcontentloaded' });

  const app = page.locator('.app');
  const sidebar = page.locator('.sidebar');
  const routeToggle = page.getByTestId('toggle-auto-collapse');
  const readStored = () => page.evaluate(() => window.localStorage.getItem('arito:sidebar-collapsed'));

  // Starts expanded (244px), localStorage untouched (null)
  await expect(app).not.toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(244);
  expect(await readStored()).toBeNull();

  // Navigate to auto-collapsed route -> 60px icon rail, aria-expanded=false, localStorage still null
  await routeToggle.click();
  await expect(app).toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(60);
  const expandBtn = page.getByRole('button', { name: 'サイドバーを展開', exact: true });
  await expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
  expect(await readStored()).toBeNull();

  // Press `[` while on auto-collapsed route -> temporarily expands to 244px without polluting localStorage
  await page.keyboard.press('[');
  await expect(app).not.toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(244);
  const collapseBtn = page.getByRole('button', { name: 'サイドバーを折りたたむ', exact: true });
  await expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
  expect(await readStored()).toBeNull();

  // Click toggle button -> re-collapses to 60px without polluting localStorage
  await collapseBtn.click();
  await expect(app).toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(60);
  expect(await readStored()).toBeNull();

  // Temporarily expand again, then leave auto-collapsed route -> restores expanded state, re-entering auto-collapses again
  await expandBtn.click();
  await expect(app).not.toHaveClass(/is-collapsed/);
  await routeToggle.click(); // leave auto-collapsed route
  await expect(app).not.toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(244);
  expect(await readStored()).toBeNull();

  await routeToggle.click(); // re-enter auto-collapsed route -> fresh 60px auto-collapse
  await expect(app).toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(60);
  expect(await readStored()).toBeNull();
  await ctx1.close();

  // 2. Persisted localStorage="1" is preserved when temporarily expanding on auto-collapsed route and restored on exit
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx2.addInitScript(() => {
    window.localStorage.setItem('arito:sidebar-collapsed', '1');
  });
  const page2 = await ctx2.newPage();
  await page2.goto(`${galleryUrl}/?shell=header&autoCollapseDemo=1&autoCollapseSidebar=1`, { waitUntil: 'domcontentloaded' });
  await expect(page2.locator('.app')).toHaveClass(/is-collapsed/);
  await page2.getByRole('button', { name: 'サイドバーを展開', exact: true }).click();
  await expect(page2.locator('.app')).not.toHaveClass(/is-collapsed/);
  expect(await page2.evaluate(() => window.localStorage.getItem('arito:sidebar-collapsed'))).toBe('1');
  // Exit auto-collapsed route -> restores persisted collapsed ("1") = 60px
  await page2.getByTestId('toggle-auto-collapse').click();
  await expect(page2.locator('.app')).toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await page2.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(60);
  expect(await page2.evaluate(() => window.localStorage.getItem('arito:sidebar-collapsed'))).toBe('1');
  await ctx2.close();

  // 3. Direct cold load on autoCollapseSidebar=1 with localStorage="0" -> starts 60px, restores 244px on exit without modifying localStorage
  const ctx3 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx3.addInitScript(() => {
    window.localStorage.setItem('arito:sidebar-collapsed', '0');
  });
  const page3 = await ctx3.newPage();
  await page3.goto(`${galleryUrl}/?shell=header&autoCollapseDemo=1&autoCollapseSidebar=1`, { waitUntil: 'domcontentloaded' });
  await expect(page3.locator('.app')).toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await page3.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(60);
  expect(await page3.evaluate(() => window.localStorage.getItem('arito:sidebar-collapsed'))).toBe('0');
  await page3.getByTestId('toggle-auto-collapse').click();
  await expect(page3.locator('.app')).not.toHaveClass(/is-collapsed/);
  await expect.poll(async () => Math.round((await page3.locator('.sidebar').boundingBox())?.width ?? 0)).toBe(244);
  expect(await page3.evaluate(() => window.localStorage.getItem('arito:sidebar-collapsed'))).toBe('0');
  await ctx3.close();

  // 4. Mobile (<=820px) keeps drawer behavior and accessibility contract intact when autoCollapseSidebar=true
  const mobileCtx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const mobilePage = await mobileCtx.newPage();
  await mobilePage.goto(`${galleryUrl}/?shell=header&autoCollapseDemo=1&autoCollapseSidebar=1`, { waitUntil: 'domcontentloaded' });
  await expect(mobilePage.locator('.app')).not.toHaveClass(/is-collapsed/);
  await expect(mobilePage.locator('.wtabs--mobile .wtabs__item')).toHaveCount(5);
  await mobilePage.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  const drawer = mobilePage.locator('.sidebar');
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute('role', 'dialog');
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  await mobilePage.getByRole('button', { name: 'メニューを閉じる', exact: true }).first().click();
  await expect(mobilePage.locator('.app')).not.toHaveClass(/is-drawer/);
  await mobileCtx.close();
});
