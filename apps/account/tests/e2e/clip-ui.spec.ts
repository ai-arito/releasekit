import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { expect, openTestDatabase, test } from './support/fixtures';

test('account integrated /app/clip supports SPA navigation across issues, feedback, and setup', async ({ page, account }) => {
  expect(account.circleId).toBeTruthy();
  expect(account.workId).toBeTruthy();

  await page.setViewportSize({ width: 1440, height: 900 });
  const clipTab = page.locator('.sidebar a[href^="/app/clip"]').first();
  await expect(clipTab).toBeVisible();
  await clipTab.click();

  await expect(page).toHaveURL(/\/app\/clip/);
  await expect(page.locator('.clip-page')).toBeVisible();

  // Open the work from HomeView into IssuesView
  const projectLink = page.locator(`a[href^="/app/clip/projects/${account.workId}"]`).first();
  await expect(projectLink).toBeVisible();
  await projectLink.click();
  await expect(page).toHaveURL(new RegExp(`/app/clip/projects/${account.workId}/issues`));
  await expect(page.locator('.clip-page')).toBeVisible();

  // Switch to Feedback tab in sidebar sub-navigation
  const feedbackLink = page.locator(`.sidebar a[href="/app/clip/projects/${account.workId}/feedback"]`).first();
  await expect(feedbackLink).toBeVisible();
  await feedbackLink.click();
  await expect(page).toHaveURL(new RegExp(`/app/clip/projects/${account.workId}/feedback`));
  await expect(page.locator('.clip-page')).toBeVisible();

  // Switch to Setup tab in sidebar sub-navigation
  const setupLink = page.locator(`.sidebar a[href="/app/clip/projects/${account.workId}/setup"]`).first();
  await expect(setupLink).toBeVisible();
  await setupLink.click();
  await expect(page).toHaveURL(new RegExp(`/app/clip/projects/${account.workId}/setup`));
  await expect(page.locator('.clip-page')).toBeVisible();

  await page.getByText('開発者向け設定', { exact: true }).click();
  const connection = page.getByRole('tabpanel');
  await expect(connection.getByRole('button', { name: 'DSN をコピー' })).toBeVisible();
  await expect(connection.getByText(/旧プラグイン互換|旧送信先 URL|送信専用トークン|トークンを再発行/)).toHaveCount(0);

  // Verify plugin download endpoint works via account
  const pluginRes = await page.request.get(`/api/v1/clip/projects/${account.workId}/plugins/rpgmaker?version=1.0.0`);
  expect(pluginRes.status()).toBe(200);
  expect(await pluginRes.text()).toContain(account.workId);
});

type Sample = { id: string; name: string; number: number };

function seedWorkPages(circleId: string, workId: string) {
  const works: Sample[] = Array.from({ length: 51 }, (_, i) => ({
    id: randomUUID(), name: `Example ${String(i + 1).padStart(2, '0')}`, number: i + 1,
  }));
  works.push({ id: workId, name: 'UI 検証作品', number: 52 });
  const hidden = { id: randomUUID(), name: 'Outside scope', number: 53 };
  const now = Date.now();
  const directory = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results', 'state/v3/d1/miniflare-D1DatabaseObject');
  for (const file of readdirSync(directory).filter(name => name.endsWith('.sqlite') && name !== 'metadata.sqlite')) {
    const db = new DatabaseSync(path.join(directory, file));
    try {
      db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN');
      const has = (table: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
      if (has('users')) {
        const insert = db.prepare("INSERT INTO works(id,circle_id,name,status,created_at,updated_at) VALUES(?,?,?,'active',?,?)");
        for (const work of works) if (work.id !== workId) insert.run(work.id, circleId, work.name, now, now);
      }
      if (has('changelog_outputs')) {
        const author = randomUUID();
        for (const work of [...works, hidden]) {
          const n = work.number;
          if (n === 2) continue; // No output, distinct from an output without releases.
          const output = randomUUID();
          db.prepare(`INSERT INTO work_language_receipts
            (work_id,circle_id,revision,primary_locale,locales_json,payload_hash,write_active,applied_at)
            VALUES(?,?,0,'ja-JP','["ja-JP"]',?,1,?)`).run(work.id, circleId, '0'.repeat(64), now);
          db.prepare(`INSERT INTO changelog_outputs
            (id,public_id,circle_id,circle_name,work_id,work_name,name,created_by_user_id,created_at,updated_at)
            VALUES(?,?,?,'Sample',?,?,'History',?,?,?)`)
            .run(output, randomUUID().replaceAll('-', '').slice(0, 16), circleId, work.id, work.name, author, now, now + n);
          db.prepare('UPDATE work_language_receipts SET write_active=0 WHERE work_id=?').run(work.id);
          if (n === 52) continue;
          for (const [version, days] of [['0', -2], ['1', -1], ['2', 1], ['3', 2]] as const) {
            const entry = randomUUID();
            db.prepare(`INSERT INTO changelog_entries
              (id,output_id,version,published_at,created_by_user_id,updated_by_user_id,created_at,updated_at)
              VALUES(?,?,?,?,?,?,?,?)`).run(entry, output, `${n}.${version}`, now + days * 86_400_000, author, author, now, now);
            db.prepare("INSERT INTO changelog_entry_localizations(entry_id,locale,content) VALUES(?,'ja-JP','Release')").run(entry);
          }
        }
      }
      if (has('error_issues')) {
        const issue = db.prepare(`INSERT INTO error_issues
          (id,circle_id,project_id,fingerprint,engine,status,error_name,message,title,occurrence_count,first_seen_at,last_seen_at,created_at,updated_at)
          VALUES(?,?,?,?,'web',?,'Error','Sample','Sample',?,?,?,?,?)`);
        for (const { id, number } of [...works, hidden]) {
          if (number === 52) continue;
          for (const [status, count] of [['open', number], [number === 51 ? 'resolved' : 'open', 2], ['resolved', 7]] as const) {
            issue.run(randomUUID(), circleId, id, randomUUID(), status, count, now, now, now, now);
          }
        }
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
  }
  return { works, hidden };
}

test('Clip and Logset keep scoped statistics and order when paging 52 works and leaving a pending page', async ({ page, account }) => {
  const { works, hidden } = seedWorkPages(account.circleId, account.workId);
  const get = async (endpoint: string) => {
    const response = await page.request.get('/api/v1/' + endpoint);
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  };
  const full = await get('logset/bootstrap');
  expect(full.outputs.map((output: { work: { id: string } }) => output.work.id))
    .toEqual(works.filter(work => work.number !== 2).map(work => work.id).reverse());
  const scoped = 'logset/bootstrap?scope=selected';
  expect((await get(scoped)).outputs).toEqual([]);
  const byWork = scoped + '&circle=' + account.circleId + '&work=';
  const target = works[50]!;
  const selected = await get(byWork + target.id);
  expect(selected.outputs).toHaveLength(1);
  expect(selected.detail.output.work.id).toBe(target.id);
  expect((await get(scoped + '&savedCircle=' + account.circleId + '&savedWork=' + account.workId)).detail.output.work.id).toBe(account.workId);
  expect((await get(byWork + hidden.id)).outputs).toEqual([]);
  const projects = (await get('clip/projects')).projects;
  expect(projects.map((p: { projectId: string }) => p.projectId)).toEqual(works.map(work => work.id));
  expect((await get('clip/projects?projectIds=' + target.id + ',' + hidden.id)).projects).toEqual([projects[50]]);

  for (const service of ['clip', 'logset'] as const) {
    const clip = service === 'clip';
    const endpoint = clip ? '**/api/v1/clip/projects?projectIds=*' : '**/api/v1/account/work-summary';
    const batches: string[][] = [];
    let ready = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let delivered = false;
    await page.route(endpoint, async route => {
      const request = route.request();
      const ids = clip ? new URL(request.url()).searchParams.get('projectIds')!.split(',')
        : request.postDataJSON().targets.map((t: { workId: string }) => t.workId);
      batches.push(ids);
      if (batches.length !== 4) return route.fallback();
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      ready = true;
      await gate;
      await route.fulfill({ response });
      delivered = true;
    });
    await page.goto(clip ? '/app/clip?view=all' : '/app/changelogs?circle=' + account.circleId);
    const cards = page.locator(clip ? '.clip-work-card' : '.work-card');
    const titles = cards.locator(clip ? '.clip-work-card__link b' : '.work-card__name b');
    const values = cards.locator(clip ? '.clip-work-primary b' : '.summary-cell__columns b');
    const verify = async (items: Sample[]) => {
      await expect(titles).toHaveText(items.map(item => item.name));
      await expect(cards.locator('.skel')).toHaveCount(0);
      const expected = items.flatMap(({ number: n }) => {
        if (clip) return n === 52 ? ['0', '0'] : [n === 51 ? '1' : '2', String(n + 9)];
        if (n === 2) return [];
        return n === 52 ? ['—', '—'] : [`v${n}.1`, `v${n}.2`];
      });
      await expect(values).toHaveText(expected);
      if (!clip && items.length === 50) await expect(cards.nth(1).getByTitle('未利用')).toContainText('—');
    };
    const first = works.slice(0, 50);
    const second = works.slice(50);
    const next = page.getByRole('button', { name: '次のページ', exact: true });
    const previous = page.getByRole('button', { name: '前のページ', exact: true });
    await verify(first);
    await next.click();
    await verify(second);
    await previous.click();
    await verify(first);
    try {
      await next.click();
      await expect(titles).toHaveText(second.map(work => work.name));
      await expect(cards.locator('.skel')).toHaveCount(4);
      await expect.poll(() => ready).toBe(true);
      await expect(values).toHaveText(clip ? ['', '', '', ''] : []);
      await previous.click();
      await verify(first);
    } finally {
      release();
    }
    await expect.poll(() => delivered).toBe(true);
    await page.waitForLoadState('networkidle');
    await verify(first);
    expect(batches).toEqual([first, second, first, second, first].map(items => items.map(work => work.id)));
    await page.unroute(endpoint);
  }
});

test('Clip bulk triage scopes updates, exports only checked errors and restores failed changes', async ({ page, account }, testInfo) => {
  const ids = Array.from({ length: 6 }, () => randomUUID());
  const db = openTestDatabase('error_issues');
  try {
    const insert = db.prepare(`INSERT INTO error_issues
      (id,circle_id,project_id,fingerprint,engine,status,error_name,message,title,occurrence_count,first_seen_at,last_seen_at,created_at,updated_at)
      VALUES(?,?,?,?,'web','open','Error',?,?,1,?,?,?,?)`);
    const now = Date.now();
    ids.forEach((id, i) => insert.run(id, i === 5 ? randomUUID() : account.circleId,
      i === 4 ? randomUUID() : account.workId, randomUUID(), 'Sample ' + i, 'Sample ' + i, now - i, now - i, now, now));
    const api = `/api/v1/clip/projects/${account.workId}/issues`;
    const update = (issueIds: string[]) => page.request.post(api + '/bulk', {
      headers: { Origin: new URL(page.url()).origin }, data: { issueIds, status: 'ignored' },
    });
    for (const invalid of [[], ['bad'], Array.from({ length: 51 }, () => randomUUID())]) {
      expect((await update(invalid)).status()).toBe(422);
      expect((await page.request.get(api + '/export?issueIds=' + invalid.join(','))).status()).toBe(422);
    }
    const mixed = [...ids.slice(3), ...ids.slice(3)];
    const exported = await page.request.get(api + '/export?includeIssueIds=true&issueIds=' + mixed.join(','));
    expect((await exported.json()).data.issueIds).toEqual(ids.slice(3, 4));
    expect((await (await update(mixed)).json()).data.updatedIds).toEqual(ids.slice(3, 4));
    const statuses = () => ids.map(id => db.prepare('SELECT status FROM error_issues WHERE id=?').get(id)?.status);
    expect(statuses()).toEqual(['open', 'open', 'open', 'ignored', 'open', 'open']);

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/app/clip/projects/' + account.workId + '/issues');
    const checks = page.getByRole('list', { name: 'エラー一覧' }).getByRole('checkbox');
    const bar = page.getByRole('group', { name: '一括操作' });
    const all = page.getByRole('checkbox', { name: 'すべて選択' });
    await all.check();
    await expect(bar).toContainText('3件選択');
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    await checks.first().click();
    await checks.last().click({ modifiers: ['Shift'] });
    await expect(all).toBeChecked();
    await checks.first().click({ modifiers: ['Shift'] });
    await expect(bar).toHaveCount(0);
    await checks.first().click();
    await checks.nth(1).click({ modifiers: ['Shift'] });
    await expect(bar).toContainText('2件選択');
    await page.screenshot({ path: testInfo.outputPath('01-clip-bulk-triage.png') });
    await bar.getByText('AI コピー').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(ids[1]);
    const report = await page.evaluate(() => navigator.clipboard.readText());
    expect(report).toContain(ids[0]);
    for (const id of ids.slice(2)) expect(report).not.toContain(id);
    await page.locator('.clip-triage-toggle').first().click();
    const pane = page.getByLabel('エラー詳細ペイン');
    await expect(pane).toContainText('Sample 0');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/issues/bulk', async route => {
      await gate;
      await route.fulfill({ status: 500, json: { error: { message: '保存失敗' } } });
    }, { times: 1 });
    const resolve = bar.getByText('解決済み');
    await resolve.click();
    try {
      await expect(checks).toHaveCount(1);
      await expect(pane).toContainText('Sample 2');
    } finally { release(); }
    await expect(checks).toHaveCount(3);
    await expect(pane).toContainText('Sample 0');
    await resolve.click();
    await expect.poll(statuses).toEqual(['resolved', 'resolved', 'open', 'ignored', 'open', 'open']);
    await expect(checks).toHaveCount(1);
    await all.check();
    await page.getByRole('group', { name: 'ステータス' }).getByText('解決済み').click();
    await expect(bar).toHaveCount(0);
    await expect(checks).toHaveCount(2);
    await all.check();
    await bar.getByText('無視').click();
    await expect.poll(statuses).toEqual(['ignored', 'ignored', 'open', 'ignored', 'open', 'open']);
    const tabs = page.getByRole('group', { name: 'ステータス' });
    await tabs.getByText('すべて').click();
    await expect(checks).toHaveCount(4);
    await all.check();
    await bar.getByText('未解決に戻す').click();
    await expect.poll(statuses).toEqual(ids.map(() => 'open'));
    await expect(tabs.locator('.seg__count')).toHaveText(['4', '0', '0', '4']);
    await expect(bar).toHaveCount(0);

    const batch = Array.from({ length: 50 }, () => randomUUID());
    for (const id of batch) insert.run(id, account.circleId, account.workId, randomUUID(), 'Limit', 'Limit', now, now, now, now);
    expect((await (await update(batch)).json()).data.updatedIds).toEqual(batch);
    const atLimit = await page.request.get(api + '/export?includeIssueIds=true&issueIds=' + batch.join(','));
    expect((await atLimit.json()).data.issueIds).toEqual(batch);
  } finally { db.close(); }
});
