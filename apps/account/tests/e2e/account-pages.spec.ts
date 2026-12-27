import { workerModules } from './support/worker-modules';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createHash, randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { expect, openTestDatabase, seedWorkPages, test } from './support/fixtures';

function withTable<T>(table: Parameters<typeof openTestDatabase>[0], run: (db: ReturnType<typeof openTestDatabase>) => T) {
  const db = openTestDatabase(table);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

// 既定の1作品・1メンバーに52件を足し、次ページの末尾だけにサービスデータを置く。
function seedPages(circleId: string) {
  const now = Date.now();
  const last = randomUUID();
  withTable('circle_members', db => {
    const work = db.prepare("INSERT INTO works(id,circle_id,name,status,created_at,updated_at) VALUES(?,?,?,'active',?,?)");
    const user = db.prepare("INSERT INTO users(id,email,email_verified_at,display_name,theme,status,webauthn_user_id,created_at,updated_at) VALUES(?,?,?,?,'dark','active',?,?,?)");
    const member = db.prepare("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'member',?)");
    for (let i = 0; i < 52; i++) {
      const id = i === 51 ? last : randomUUID();
      const name = 'Work' + String(i).padStart(2, '0');
      work.run(id, circleId, name, now, now);
      user.run(id, id + '@example.test', now, name, id, now, now);
      member.run(circleId, id, now);
    }
  });
  return last;
}

function seedOutput(circleId: string, workId: string) {
  const now = Date.now();
  return withTable('changelog_outputs', db => {
    const output = randomUUID();
    const hash = createHash('sha256').update(JSON.stringify({ circleId, workId, primaryLocale: 'ja', locales: ['ja'] })).digest('hex');
    db.prepare(`INSERT INTO work_language_receipts
      (work_id,circle_id,revision,operation_id,primary_locale,locales_json,payload_hash,write_active,applied_at)
      VALUES(?,?,0,NULL,'ja','["ja"]',?,1,?)`).run(workId, circleId, hash, now);
    db.prepare(`INSERT INTO changelog_outputs
      (id,public_id,circle_id,circle_name,work_id,work_name,name,primary_locale,enabled_locales_json,created_by_user_id,created_at,updated_at)
      VALUES(?,?,?,'Test',?,'Work51','Work51','ja','["ja"]',?,?,?)`)
      .run(output, randomUUID().replaceAll('-', '').slice(0, 16), circleId, workId, workId, now, now);
    db.prepare('UPDATE work_language_receipts SET write_active=0 WHERE work_id=?').run(workId);
    return output;
  });
}

function seedServices(circleId: string, workId: string) {
  const now = Date.now();
  const later = now + 600_000;
  withTable('links', db => {
    db.prepare(`INSERT INTO links(id,code,circle_id,destination_url,created_by_user_id,created_at,updated_at,work_id)
      VALUES(?,?,?,'https://example.invalid',?,?,?,?)`)
      .run(randomUUID(), randomUUID().slice(0, 7), circleId, workId, now, now, workId);
  });
  const output = seedOutput(circleId, workId);
  withTable('changelog_outputs', db => {
    db.prepare(`INSERT INTO changelog_entries(id,output_id,version,published_at,created_by_user_id,updated_by_user_id,created_at,updated_at)
      VALUES(?,?,'9.1',?,?,?,?,?)`).run(randomUUID(), output, later, workId, workId, now, now);
  });
  withTable('banners', db => {
    const banner = randomUUID();
    db.prepare(`INSERT INTO banners(id,scope,circle_id,work_id,priority,starts_at,created_by_user_id,created_at,updated_at)
      VALUES(?,'work',?,?,1,?,?,?,?)`).run(banner, circleId, workId, later, workId, now, now);
    db.prepare(`INSERT INTO banner_variants
      (banner_id,locale,use_default_content,destination_url,media_key,media_type,content_type,file_name,byte_size,created_at,updated_at)
      VALUES(?,'ja',0,'https://example.invalid',?,'image','image/png','test.png',1,?,?)`).run(banner, banner, now, now);
  });
  withTable('error_issues', db => {
    db.prepare(`INSERT INTO error_issues
      (id,circle_id,project_id,fingerprint,engine,error_name,message,title,first_seen_at,last_seen_at,created_at,updated_at)
      VALUES(?,?,?,?,'godot','Error','test','test',?,?,?,?)`).run(randomUUID(), circleId, workId, workId, now, now, now, now);
  });
}

const quickActions = [
  ['サークルを作成', 'サークルを作成', 'circle'],
  ['作品を追加', '作品を作成', 'work'],
  ['リンクを作成', 'リンクを作成', 'link'],
  ['バナーを作成', 'バナーを追加', 'banner'],
  ['更新履歴を追加', null, 'changelog'],
] as const;

test('palette quick creation opens once per selection, including the current route', async ({ page, account }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedOutput(account.circleId, account.workId);
  const route = `/app/circles/${account.circleId}/works/${account.workId}`;
  const palette = page.locator('.palette[open]');
  const actions = palette.getByRole('group', { name: '操作' });
  for (const [title, dialog, keyword] of quickActions) {
    await page.goto(route);
    await expect(page.getByRole('heading', { name: 'UI 検証作品', exact: true })).toBeVisible();
    await page.keyboard.press('Meta+k');
    await expect(palette.locator('input')).toBeFocused();
    if (keyword === 'circle') {
      await palette.locator('input').fill('新規');
      await expect(actions.getByRole('option')).toHaveCount(5);
      await page.screenshot({ path: info.outputPath('issue-136-palette-actions.png'), animations: 'disabled' });
    }
    await palette.locator('input').fill(keyword);
    await actions.getByText(title, { exact: true }).click();
    const editor = dialog ? page.getByRole('dialog', { name: dialog }) : page.locator('.chg-studio__pane');
    await expect(editor).toBeVisible();
    if (keyword === 'circle') {
      await page.keyboard.press('Escape');
      await expect(editor).toBeHidden();
      await page.keyboard.press('/');
      await actions.getByText(title, { exact: true }).click();
      await expect(editor).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(editor).toBeHidden();
      await page.goBack();
      await expect(page).toHaveURL(/\/app\/circles$/);
      await expect(editor).toBeHidden();
      await page.reload();
      await expect(page.getByRole('heading', { name: 'サークル', exact: true })).toBeVisible();
      await expect(editor).toBeHidden();
    }
  }
});

test('palette quick creation excludes unauthorized actions', async ({ page, account }) => {
  const admin = seedPages(account.circleId);
  withTable('circle_members', db => {
    db.prepare("UPDATE circle_members SET role='admin' WHERE circle_id=? AND user_id=?").run(account.circleId, admin);
    db.prepare("UPDATE circle_members SET role='member' WHERE circle_id=? AND role='owner'").run(account.circleId);
  });
  await page.goto(`/app?circle=${account.circleId}&from=account`);
  await expect(page.getByRole('heading', { name: '概要', exact: true })).toBeVisible();
  await page.locator('.topbar').getByRole('button', { name: '検索', exact: true }).click();
  const input = page.locator('.palette[open] input');
  await expect(input).toBeFocused();
  await input.fill('作成');
  const actions = page.getByRole('group', { name: '操作' });
  await expect(actions.getByText('サークルを作成')).toBeVisible();
  await expect(actions.getByRole('option')).toHaveCount(1);
});

test('palette opens the first changelog entry once without an output', async ({ page, account }) => {
  const output = withTable('changelog_outputs', db =>
    db.prepare('SELECT id FROM changelog_outputs WHERE work_id = ?').get(account.workId));
  expect(output).toBeUndefined();
  await page.goto(`/app/circles/${account.circleId}/works/${account.workId}`);
  await expect(page.locator('.home-stack[aria-busy="false"]')).toBeVisible();
  await page.keyboard.press('/');
  await page.locator('.palette[open]').getByText('更新履歴を追加', { exact: true }).click();
  const editor = page.locator('.chg-studio__pane');
  await expect(editor).toBeVisible();
  await page.getByRole('button', { name: 'エディタを閉じる' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: '最初の更新履歴を追加' })).toBeVisible();
  await expect(editor).toBeHidden();
});

test('public landing and login respect safe areas', async ({ page }, info) => {
  const session = await page.context().newCDPSession(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, height, top, side, bottom] of [[390, 844, 44, 0, 34], [812, 375, 0, 44, 21]] as const) {
    await page.setViewportSize({ width, height });
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, left: side, right: side, bottom } });
    for (const route of ['/', '/login']) {
      await page.goto(route);
      const landing = route === '/';
      const header = page.locator(landing ? '.lp-header__action' : '.outside__head > :first-child');
      await expect(header).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${landing ? 'landing' : 'login'}-${width}.png`), animations: 'disabled' });
      const controls = page.locator(landing
        ? '.lp-header > a, .lp-header__action, .lp-main > *, .lp-footer > *'
        : '.outside__head > *, .outside__card, .outside__foot > *');
      const bounds = await controls.evaluateAll(elements => elements.map(el => {
        const { top, left, right, bottom } = el.getBoundingClientRect();
        return { top, left, right, bottom };
      }));
      expect.soft(Math.min(...bounds.map(box => box.top))).toBeGreaterThanOrEqual(top);
      expect.soft(Math.min(...bounds.map(box => box.left))).toBeGreaterThanOrEqual(side);
      expect.soft(Math.max(...bounds.map(box => box.right))).toBeLessThanOrEqual(width - side);
      const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      expect.soft(Math.round(Math.max(...bounds.map(box => box.bottom)))).toBeLessThanOrEqual(pageHeight - bottom);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    }
  }
});

test('palette quick creation respects safe areas and focuses on open', async ({ page, account }, info) => {
  const session = await page.context().newCDPSession(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, height, top, side] of [[390, 844, 44, 0], [844, 390, 0, 44]] as const) {
    await page.setViewportSize({ width, height });
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, left: side, right: side, bottom: 21 } });
    await page.goto(`/app/circles/${account.circleId}/works/${account.workId}`);
    await expect(page.getByRole('heading', { name: 'UI 検証作品', exact: true })).toBeVisible();
    await expect(page.locator('.home-stack[aria-busy="false"]')).toBeVisible();
    await expect(page.locator('meta[name=viewport]')).toHaveAttribute('content', /viewport-fit=cover/);
    const shell = page.locator(width === 390 ? '.mhead' : '.sidebar');
    const box = await shell.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(side);
    expect(box!.y).toBeGreaterThanOrEqual(top);
    const shifts = await page.evaluateHandle(() => {
      const values: number[] = [];
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if ('hadRecentInput' in entry && !entry.hadRecentInput && 'value' in entry) values.push(Number(entry.value));
        }
      });
      observer.observe({ type: 'layout-shift' });
      return { values, observer };
    });
    if (width === 390) await page.locator('.mhead').getByRole('button', { name: '検索' }).click();
    else await page.keyboard.press('/');
    const palette = page.locator('.palette[open]');
    const input = palette.locator('input');
    await expect(input).toBeFocused();
    await expect(palette).toHaveCSS('animation-name', 'none');
    await expect(palette.getByText('サークルを作成')).toBeVisible();
    const title = await palette.getByText('検索', { exact: true }).boundingBox();
    expect(title!.y).toBeGreaterThanOrEqual(top);
    const bounds = await input.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(top);
    expect(bounds!.x).toBeGreaterThanOrEqual(side);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width - side);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    if (width === 390) await page.screenshot({ path: info.outputPath('issue-136-mobile-palette.png') });
    await input.pressSequentially('new');
    await expect(palette.getByRole('group', { name: '操作' }).getByRole('option')).toHaveCount(5);
    await expect(palette.getByText('サークルを作成')).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    expect(await shifts.evaluate(({ values, observer }) => {
      observer.disconnect();
      return values;
    })).toEqual([]);
    await shifts.dispose();
  }
});

test('サポートは初回取得だけでログイン状態を判定し、未ログインでも公開画面を表示する', async ({ page, account: _account }) => {
  const requests: string[] = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/v1/account/me' || pathname === '/api/v1/account/bootstrap') requests.push(pathname);
  });
  await page.goto('/app/support');
  await expect(page.getByRole('heading', { name: 'サポート', exact: true })).toBeVisible();
  await expect(page.locator('.public-support')).toHaveCount(0);
  expect(requests).toEqual(['/api/v1/account/bootstrap']);

  await page.context().clearCookies();
  await page.goto('/app/support');
  await expect(page.locator('.public-support').getByRole('heading', { name: 'サポート', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/support$/);
});

test('作品とメンバーの50件境界、CSV招待、全作品の集計と予約', async ({ page, account }, info) => {
  const { circleId } = account;
  const last = seedPages(circleId);
  seedServices(circleId, last);
  const path = '/app/circles/' + circleId;
  const requests: number[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/work-summary')) requests.push(request.postDataJSON().targets.length);
  });
  const next = page.getByRole('button', { name: '次のページ' });
  await page.goto(path + '/works');
  await expect(page.locator('a.row[href*="/works/"]')).toHaveCount(50);
  await next.click();
  await expect(page.getByText('Work51', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '前のページ' }).click();
  await expect(page.getByText('Work00', { exact: true })).toBeVisible();

  await page.goto(path + '/members');
  await expect(page.locator('tbody tr')).toHaveCount(50);
  await page.getByRole('button', { name: 'メンバーを招待' }).click();
  await page.getByText('CSVで一括', { exact: true }).click();
  await page.locator('input[type=file][accept*="csv"]').setInputFiles({
    name: 'sample.csv', mimeType: 'text/csv', buffer: Buffer.from('email\n' + last + '@example.test\nnew@example.test'),
  });
  await expect(page.getByText(/すでにメンバーの1人には送りません/)).toBeVisible();
  await page.keyboard.press('Escape');
  await next.click();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(page.getByText('Work51', { exact: true })).toBeVisible();

  for (const url of [path, '/app']) {
    await page.goto(url);
    const tiles = page.locator('.work-tile');
    await expect(tiles).toHaveCount(50);
    const tools = page.locator('.home-stack');
    await expect(tools.locator('a[href*="/app/links"]')).toContainText('1件');
    await expect(tools.locator('a[href*="/app/banners"]')).toContainText('予約 1');
    await expect(tools).toContainText('予約作品 1件');
    await expect(tools).toContainText('要確認 1');
    const schedules = page.locator('[aria-label="直近の予約一覧"] li');
    await expect(schedules).toHaveCount(2);
    await expect(schedules.first()).toContainText('Work51');
    await expect(schedules.last()).toContainText('v9.1');
    await next.click();
    await expect(tiles).toHaveCount(3);
    await expect(tiles.last()).toContainText('Work51');
    await expect(tiles.locator('[aria-busy=true]')).toHaveCount(0);
  }
  expect(requests).toEqual(expect.arrayContaining([50, 3]));
  expect(Math.max(...requests)).toBe(50);

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(path + '/works');
  await next.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.screenshot({ path: info.outputPath('page1.png') });
  await next.click();
  const end = page.getByText('Work51', { exact: true });
  await expect(end).toBeVisible();
  await page.screenshot({ path: info.outputPath('page2.png') });
  await end.click();
  await expect(page.locator('.home-log')).toContainText('9.1');
});

test('従来の全件取得、ページ範囲と閲覧権限、サービス別集計の非表示', async ({ page, account }) => {
  const { circleId } = account;
  const last = seedPages(circleId);
  seedServices(circleId, last);
  type ListResult = { total: number; items: unknown[] };
  const get = <T = unknown>(path: string) => page.evaluate(async path => {
    const response = await fetch('/api/v1/circles/' + path);
    return { status: response.status, data: (await response.json() as { data: T }).data };
  }, path);
  for (const resource of ['works', 'members']) {
    const path = circleId + '/' + resource;
    const all = (await get(path)).data;
    expect(all).toHaveLength(53);
    const first = (await get<ListResult>(path + '?offset=0')).data;
    const second = (await get<ListResult>(path + '?offset=50')).data;
    expect(first.total).toBe(53);
    expect(first.items).toHaveLength(50);
    expect([...first.items, ...second.items]).toEqual(all);
    expect((await get(path + '?offset=-1')).status).toBe(400);
  }
  expect((await get(randomUUID() + '/overview')).status).toBe(404);
  const userId = withTable('circle_members', db => {
    const owner = db.prepare("SELECT user_id FROM circle_members WHERE circle_id=? AND role='owner'").get(circleId);
    if (typeof owner?.user_id !== 'string') throw new Error('オーナーが見つかりません');
    db.prepare("UPDATE circle_members SET role='admin' WHERE circle_id=? AND user_id=?").run(circleId, last);
    db.prepare("UPDATE circle_members SET role='member' WHERE circle_id=? AND user_id=?").run(circleId, owner.user_id);
    return owner.user_id;
  });
  for (const route of ['overview', 'works?offset=0', 'work-names?id=' + last, 'members?offset=0']) {
    expect((await get(circleId + '/' + route)).status).toBe(403);
  }
  withTable('permission_groups', db => {
    const group = randomUUID();
    const now = Date.now();
    db.prepare(`INSERT INTO permission_groups(id,circle_id,name,description,is_default,is_system,created_at,updated_at)
      VALUES(?,?,'Work list','',0,0,?,?)`).run(group, circleId, now, now);
    for (const permission of ['circle.view', 'work.view', 'member.view']) {
      db.prepare('INSERT INTO permission_group_permissions(group_id,permission) VALUES(?,?)').run(group, permission);
    }
    db.prepare('INSERT INTO member_permission_groups(circle_id,user_id,group_id,assigned_at) VALUES(?,?,?,?)')
      .run(circleId, userId, group, now);
  });
  const limited = await get<Record<'li1' | 'logset' | 'banner' | 'clip', { status: string }> & { schedules: unknown[] }>(circleId + '/overview');
  expect(limited.status).toBe(200);
  for (const service of ['li1', 'logset', 'banner', 'clip'] as const) expect(limited.data[service].status).toBe('forbidden');
  expect(limited.data.schedules).toEqual([]);
  const members = (await get<{ items: { id: string; email: string | null }[] }>(circleId + '/members?offset=50')).data.items;
  expect(members).toHaveLength(3);
  for (const member of members) if (member.id !== userId) expect(member.email).toBeNull();
});

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 75; i++) {
    if (await target.evaluate(button => button === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

test('作品切替は閉じたまま取得せず、読み込み行を制限し、末尾作品をキーボードで選択・再表示できる', async ({ page, account }, info) => {
  const { circleId } = account;
  const last = seedPages(circleId);
  const offsets: string[] = [];
  const url = '**/api/v1/circles/' + circleId + '/works?offset=*';
  let resume!: () => void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  await page.route(url, async route => {
    offsets.push(new URL(route.request().url()).searchParams.get('offset') ?? '');
    if (offsets.length === 1) await hold;
    await route.continue();
  });
  await page.goto('/app/circles/' + circleId + '/members');
  const trigger = page.getByRole('button', { name: /作業対象を切り替える/ }).first();
  const column = page.locator('.wsp__col[aria-label="作品"]:visible');
  const panel = page.locator('.wsp__cols');
  await expect(page.locator('tbody tr')).toHaveCount(50);
  await expect(panel).toHaveCount(0);
  expect(offsets).toEqual([]);
  try {
    await trigger.press('Enter');
    await expect(column.locator('span.opt[aria-hidden=true]')).toHaveCount(11);
    await page.screenshot({ path: info.outputPath('loading.png') });
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    expect(offsets).toEqual(['0']);
  } finally {
    const firstPage = page.waitForResponse(url);
    resume();
    await (await firstPage).finished();
  }

  for (const reopen of [false, true]) {
    await trigger.press('Enter');
    const next = column.getByRole('button', { name: '次のページ' });
    await expect(next).toBeVisible();
    await tabTo(page, next);
    await page.keyboard.press('Enter');
    const end = column.locator('button.opt').filter({ hasText: 'Work51' });
    await expect(end).toHaveAttribute('aria-pressed', String(reopen));
    await tabTo(page, end);
    await page.screenshot({ path: info.outputPath(reopen ? 'reopen.png' : 'last.png') });
    if (reopen) {
      await page.keyboard.press('Escape');
      break;
    }
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp('/works/' + last));
    await expect(trigger).toContainText('Work51');
    await page.reload();
    await expect(trigger).toContainText('Work51');
    await expect(panel).toHaveCount(0);
  }
  await expect(panel).toHaveCount(0);
  expect(offsets).toEqual(['0', '0', '50', '0', '50']);
});

test('API 連携は編集時だけ作品をページ取得し、限定範囲と全作品を再読込できる', async ({ page, account }, info) => {
  const { circleId } = account;
  seedPages(circleId);
  const path = '/api/v1/circles/' + circleId;
  const pages: string[] = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname === path + '/works') pages.push(url.search);
  });
  await page.goto('/app/circles/' + circleId + '/integrations');
  await expect(page.getByRole('heading', { name: 'API 連携はありません', exact: true })).toBeVisible();
  expect(pages).toEqual([]);
  await page.route('**/works?offset=0', route => route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: '権限不足' } } }), { times: 1 });
  await page.getByRole('button', { name: '連携を作成' }).first().click();
  const dialog = page.getByRole('dialog');
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  await expect(button('作成')).toBeDisabled();
  await button('再試行').click();
  await expect(dialog.locator('.integration-work')).toHaveCount(50);
  await dialog.locator('input[name=name]').fill('ページ連携');
  await button('作品を個別に選択').click();
  const work = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
  await expect(work('UI 検証作品')).toBeChecked();
  await work('UI 検証作品').press('Space');
  await expect(button('作成')).toBeDisabled();
  await work('UI 検証作品').press('Space');
  await button('次のページ').click();
  await work('Work51').press('Space');
  await expect(work('Work51')).toBeChecked();
  await button('前のページ').click();
  await expect(work('UI 検証作品')).toBeChecked();
  await button('次のページ').click();
  await expect(work('Work51')).toBeChecked();
  await dialog.screenshot({ path: info.outputPath('limited.png') });
  await button('作成').click();
  const row = page.locator('button.row').filter({ hasText: 'ページ連携' });
  await expect(row).toBeVisible();
  await page.reload();
  await row.click();
  await expect(dialog.locator('dd').filter({ hasText: 'Work51' })).toContainText('UI 検証作品');
  expect(pages).toEqual(['?offset=0', '?offset=0', '?offset=50', '?offset=0', '?offset=50']);
  await button('編集').click();
  await expect(work('UI 検証作品')).toBeChecked();
  await button('次のページ').click();
  await expect(work('Work51')).toBeChecked();
  await dialog.getByRole('radio', { name: 'すべての作品' }).check();
  await button('保存').click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await row.click();
  await expect(dialog.getByText('すべて', { exact: true })).toBeVisible();
});

test('サークル詳細は初期・保存・復帰時の権限を共有し、別IDの遅い応答を破棄する', async ({ page, account }, info) => {
  const { circleId } = account;
  const { otherId } = seedWorkPages(circleId);
  const settings = (id: string) => '/app/circles/' + id + '/settings';
  const detail = (id: string) => '/api/v1/circles/' + id;
  const requests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && [detail(circleId), detail(otherId)].includes(path)) requests.push(path);
  });
  await page.goto(settings(circleId));
  const name = page.locator('#circle-name');
  await expect(name).toHaveValue('UI 検証サークル');
  expect(requests).toEqual([]);
  await name.fill('保存後の名前');
  let releaseFocus!: () => void;
  const delayed = new Promise<void>(resolve => { releaseFocus = resolve; });
  let captured = false;
  await page.route('**/account/bootstrap?*', async route => {
    const before = await route.fetch();
    captured = true;
    await delayed;
    await route.fulfill({ response: before });
  }, { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  try {
    await expect.poll(() => captured).toBe(true);
    await page.getByRole('form', { name: 'サークル設定' }).getByRole('button', { name: '保存' }).click();
    await expect(page.getByText('保存しました。', { exact: true }).first()).toBeVisible();
  } finally { releaseFocus(); }
  await expect(page.getByRole('link', { name: '保存後の名前', exact: true }).first()).toBeVisible();
  expect(requests).toEqual([]);

  const go = (id: string) => page.evaluate(path => {
    history.pushState(null, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, settings(id));
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**' + detail(otherId), async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await go(otherId);
    await expect.poll(() => requests.length).toBe(1);
    await go(circleId);
    await expect(name).toHaveValue('保存後の名前');
  } finally { resume(); }
  await page.waitForLoadState('networkidle');
  await expect(name).toHaveValue('保存後の名前');
  await go(otherId);
  await expect(name).toHaveValue('切替先サークル');
  expect(requests).toEqual([detail(otherId), detail(circleId), detail(otherId)]);
  const otherAdmin = seedPages(otherId);
  withTable('users', db => {
    db.prepare("UPDATE circle_members SET role='admin' WHERE circle_id=? AND user_id=?").run(otherId, otherAdmin);
    db.prepare("UPDATE circle_members SET role='member' WHERE circle_id=? AND role='owner'").run(otherId);
  });
  const refreshed = page.waitForResponse(response => response.url().includes('/account/bootstrap?'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect((await refreshed).ok()).toBeTruthy();
  await expect(name).toHaveCount(0);
  await expect(page.getByText(/サークル設定の変更/).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('revoked.png') });
});

test('ReleaseKit の認可画面と MCP の接続先を確認する', async () => {
  const config = JSON.parse(readFileSync('dist/releasekit_account/wrangler.json', 'utf8'));
  const origin = 'https://kit.selfhost.example';
  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'releasekit-account',
      ...workerModules(),
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      bindings: {
        ...config.vars,
        APP_ORIGIN: origin + '/',
        LOGSET_PUBLIC_ORIGIN: 'https://l.selfhost.example/',
        CLIP_PUBLIC_ORIGIN: 'https://c.selfhost.example',
      },
      kvNamespaces: ['OAUTH_KV'],
      assets: {
        directory: path.resolve('dist/client'),
        binding: 'ASSETS',
        run_worker_first: config.assets.run_worker_first,
        routerConfig: { has_user_worker: true },
      },
    }],
  }));
  try {
    for (const route of ['/authorize?state=a%2Bb', '/integration/authorize', '/login', '/api/health', '/login/email']) {
      const response = await mf.dispatchFetch(origin + route, { redirect: 'manual' });
      expect(response.status, route).toBe(200);
      const connect = response.headers.get('content-security-policy')?.match(/connect-src [^;]+/)?.[0].split(' ');
      expect(connect).toEqual(expect.arrayContaining(['https://l.selfhost.example', 'https://c.selfhost.example']));
    }
    const server = await mf.dispatchFetch(origin + '/.well-known/oauth-authorization-server', { redirect: 'manual' });
    expect(await server.json()).toMatchObject({ issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/oauth/token' });
    for (const suffix of ['', '/mcp']) {
      const metadata = await mf.dispatchFetch(origin + '/.well-known/oauth-protected-resource' + suffix, { redirect: 'manual' });
      expect(metadata.status).toBe(200);
      expect(await metadata.json()).toMatchObject({ resource: origin + '/mcp', authorization_servers: [origin] });
    }
    expect((await mf.dispatchFetch(origin + '/mcp', { redirect: 'manual' })).status).toBe(401);
  } finally {
    await mf.dispose();
  }
});

test('公開資料は静的配信し、拡張子なしのガイドはテーマ付きHTMLを返す', async ({ request }) => {
  const files = [
    '/docs/banners/public-json.md', '/docs/links/mcp-setup.md',
    '/docs/integrations/banner-public-json.md', '/docs/integrations/codex-mcp.md',
    '/docs/integrations/li1-mcp.md', '/docs/integrations/setup.md',
    '/docs/integrations/openapi.json', '/security.txt', '/robots.txt', '/llms.txt',
  ];
  for (const file of files) {
    const response = await request.get(file);
    expect(response.status(), file).toBe(200);
    const headers = response.headers();
    const mime = file.endsWith('.md') ? 'text/markdown' : file.endsWith('.json') ? 'application/json' : 'text/plain';
    expect(headers['content-type'], file).toBe(mime + '; charset=utf-8');
    expect(headers['cache-control'], file).toBe('public, max-age=3600');
    expect(headers['content-security-policy'], file).toContain("default-src 'none'");
    expect(headers['x-request-id'], file).toBeUndefined();
    expect(await response.body()).toEqual(readFileSync('public' + file));
  }
  const index = await request.get('/index.html', { maxRedirects: 0 });
  expect(index.status()).toBe(307);
  expect(index.headers().location).toBe('/');
  for (const route of ['/', '/docs/ai-search', '/docs/links/embed-guide', '/docs/changelogs/guide']) {
    const response = await request.get(route, { headers: { Cookie: '__Host-account_theme=dark' } });
    expect(response.status(), route).toBe(200);
    expect(response.headers()['cache-control'], route).toContain('private');
    expect(response.headers()['content-security-policy'], route).toContain("default-src 'self'");
    expect(await response.text(), route).toContain('data-theme-source="server"');
  }
});

test('作品ホームは初回の4ツールを対等に扱い、運用時は予約と直近公開を分ける', async ({ page, account }, info) => {
  const home = `/app/circles/${account.circleId}/works/${account.workId}`;
  const capture = async (file: string) => {
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.screenshot({ path: info.outputPath(file + '.png'), fullPage: true });
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/account/work-summary', async route => {
    await pending;
    await route.continue();
  }, { times: 1 });
  await page.goto(home);
  await expect(page.locator('.home-loading')).toBeVisible();
  const shifts = await page.evaluateHandle(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const values: unknown[] = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if ('hadRecentInput' in entry && !entry.hadRecentInput && 'value' in entry) {
          values.push(entry.value);
        }
      }
    });
    observer.observe({ type: 'layout-shift' });
    return { values, observer };
  });
  resume();
  const start = page.locator('.home-start');
  await expect(start.locator('.home-row .btn--secondary')).toHaveCount(4);
  await expect(start.locator('.btn--primary')).toHaveCount(0);
  await capture('work-home-fresh-1440');
  expect(await shifts.evaluate(({ values, observer }) => {
    observer.disconnect();
    return values;
  })).toEqual([]);
  await start.getByText('リンクを作る').click();
  await expect(page.getByRole('dialog', { name: 'リンクを作成' })).toBeVisible();
  await page.goto(home + '#languages');
  await expect(page.getByRole('dialog', { name: '対応言語' })).toBeVisible();
  await page.keyboard.press('Escape');
  seedServices(account.circleId, account.workId);
  withTable('changelog_outputs', db => {
    const now = Date.now();
    for (const version of ['1.0', '1.1']) {
      const id = randomUUID();
      db.prepare(`INSERT INTO changelog_entries(id,output_id,version,published_at,created_by_user_id,updated_by_user_id,created_at,updated_at)
        SELECT ?,id,?,?,?,?,?,? FROM changelog_outputs WHERE work_id=?`)
        .run(id, version, now - (version === '1.0' ? 86400000 : 1000), account.workId, account.workId, now, now, account.workId);
      db.prepare("INSERT INTO changelog_entry_localizations(entry_id,locale,title,content) VALUES(?,'ja',?,'更新')")
        .run(id, version === '1.0' ? '体験版公開' : '製品版公開');
    }
  });
  await page.goto(home);
  await page.reload();
  const rows = page.locator('.home-release');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('公開予約');
  await expect(rows.nth(1)).toContainText('製品版公開');
  await expect(rows.last()).toContainText('体験版公開');
  await capture('work-home-active-1440');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.wtabs--mobile .wtabs__item')).toHaveCount(5);
  const buttons = page.locator('.home-stack .btn:visible, .home-stack button:visible, .work-identity button:visible');
  await expect(buttons).toHaveCount(9);
  for (const button of await buttons.all()) {
    expect((await button.boundingBox())!.height, await button.innerText()).toBeGreaterThanOrEqual(44);
  }
  await capture('work-home-mobile-390');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/circles/${account.circleId}`);
  await expect(page.locator('.home-summary a')).toHaveCount(4);
  await expect(page.locator('.work-tile')).toContainText('UI 検証作品');
  await expect(page.locator('.home-summary')).toHaveCount(2);
  await expect(page.locator('.home-summary').last()).toContainText('予約作品 1件');
  expect(await page.locator('.home-summary').last().evaluate(bar => bar.clientHeight)).toBe(52);
  await capture('circle-home-1440');
});

test('作品ホームで集計の取得に失敗したとき再試行で復帰できる', async ({ page, account }) => {
  await page.route('**/account/work-summary', route => route.fulfill({
    status: 503, json: { error: { code: 'DATABASE_OVERLOADED', message: '集計を取得できません。' } },
  }), { times: 1 });
  await page.goto(`/app/circles/${account.circleId}/works/${account.workId}`);
  const retry = page.getByRole('button', { name: '再試行', exact: true });
  await expect(page.locator('.home-stack')).toContainText('取得失敗');
  await retry.click();
  await expect(page.getByRole('heading', { name: '使いたいツールから始める' })).toBeVisible();
  await expect(retry).toHaveCount(0);
});
