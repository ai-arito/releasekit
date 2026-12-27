import { randomUUID } from 'node:crypto';
import { buildSync } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { expect, openTestDatabase, test } from './support/fixtures';

test('Clip keeps long work and circle names clear of the card arrow', async ({ page, account }) => {
  const title = '長い作品タイトルのサンプルテスト Ver.2.5';
  const circle = '長いサークル名のサンプルテスト 制作チーム';
  const db = openTestDatabase('users');
  try {
    db.prepare('UPDATE works SET name=? WHERE id=?').run(title, account.workId);
    db.prepare('UPDATE circles SET name=? WHERE id=?').run(circle, account.circleId);
  } finally {
    db.close();
  }

  await page.goto('/app/clip?view=all');
  const card = page.locator('.clip-work-card').filter({ hasText: title });
  await expect(card.locator('.clip-work-card__names small')).toHaveText(circle);
  await expect(card.locator('.clip-work-card__header > svg')).toBeVisible();
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => document.fonts.ready);
    const bounds = await card.evaluate(el => {
      const arrow = el.querySelector('.clip-work-card__header > svg')!.getBoundingClientRect();
      const names = el.querySelectorAll('.clip-work-card__names b, .clip-work-card__names small');
      return {
        card: el.getBoundingClientRect().right,
        arrow: arrow.left,
        names: Array.from(names, name => name.getBoundingClientRect().right),
      };
    });
    expect(bounds.names).toHaveLength(2);
    for (const right of bounds.names) {
      expect(right).toBeLessThanOrEqual(bounds.arrow);
      expect(right).toBeLessThanOrEqual(bounds.card);
    }
  }
});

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

test('Clip feedback triage advances, copies contact details and enforces project and member boundaries', async ({ page, account }, testInfo) => {
  const db = openTestDatabase('error_issues');
  const members = openTestDatabase('circle_members');
  const ids = Array.from({ length: 7 }, () => randomUUID());
  const now = Date.now();
  const api = '/api/v1/clip/projects/' + account.workId + '/feedback/bulk';
  const post = (data: object) => page.request.post(api, { headers: { Origin: new URL(page.url()).origin }, data });
  const statuses = () => ids.map(id => db.prepare('SELECT status FROM feedback_reports WHERE id=?').get(id)?.status);
  try {
    const insert = db.prepare(`INSERT INTO feedback_reports
      (id,circle_id,project_id,external_id,message,contact_name,contact_email,occurred_at,received_at,created_at,updated_at)
      VALUES(?,?,?,?,?,'Tester','tester@example.com',?,?,?,?)`);
    ids.forEach((id, i) => insert.run(id, i === 6 ? randomUUID() : account.circleId,
      i === 5 ? randomUUID() : account.workId, randomUUID(), 'Feedback ' + i, now, now - i, now, now));
    const mixed = { feedbackIds: [...ids.slice(4), ids[4]] };
    expect((await post({ action: 'delete', ...mixed, status: 'open' })).status()).toBe(422);
    expect((await post({ action: 'status', feedbackIds: [], status: 'open' })).status()).toBe(422);
    expect((await (await post({ ...mixed, action: 'status', status: 'resolved' })).json()).data.updatedIds).toEqual(ids.slice(4, 5));
    expect(statuses().slice(4)).toEqual(['resolved', 'open', 'open']);
    expect((await (await post({ ...mixed, action: 'delete' })).json()).data.deletedIds).toEqual(ids.slice(4, 5));
    expect(statuses().slice(4)).toEqual([undefined, 'open', 'open']);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/app/clip/projects/' + account.workId + '/feedback');
    const pane = page.locator('.clip-triage-pane');
    const rows = page.locator('.clip-issue-row');
    await expect(rows).toHaveCount(4);
    await rows.first().locator('.clip-triage-toggle').click();
    await expect(page).toHaveURL(new RegExp('feedback=' + ids[0]));
    await pane.getByRole('button', { name: '連絡先をコピー' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('tester@example.com');
    await page.screenshot({ path: testInfo.outputPath('feedback-pane.png') });
    await pane.getByRole('button', { name: '解決済みにする' }).click();
    await expect(page).toHaveURL(new RegExp('feedback=' + ids[1]));
    await expect(pane.locator('.clip-feedback-message')).toHaveText('Feedback 1');
    await pane.getByRole('button', { name: '閉じる' }).click();
    await expect(pane).toHaveCount(0);
    await expect(page).not.toHaveURL(/feedback=/);
    const boxes = rows.getByRole('checkbox');
    await boxes.first().check();
    await boxes.nth(2).click({ modifiers: ['Shift'] });
    const bulk = page.locator('.clip-bulk');
    await expect(bulk).toContainText('3件選択');
    await bulk.getByText('解決済み').click();
    await expect(rows).toHaveCount(0);
    expect(statuses().slice(0, 4)).toEqual(Array(4).fill('resolved'));
    const tabs = page.getByRole('group', { name: 'ステータス' });
    await tabs.getByText('解決済み').click();
    await rows.first().locator('.clip-triage-toggle').click();
    await expect(pane.getByRole('button', { name: '未解決に戻す' })).toHaveClass(/btn--secondary/);
    await page.getByLabel('すべて選択').check();
    await bulk.getByText('無視').click();
    await expect(rows).toHaveCount(0);
    await expect(pane).toHaveCount(0);
    expect(statuses().slice(0, 4)).toEqual(Array(4).fill('ignored'));
    await tabs.getByText('無視').click();
    await boxes.first().check();
    await boxes.nth(2).click({ modifiers: ['Shift'] });
    await bulk.getByText('削除').click();
    await page.getByRole('dialog').getByText('削除する').click();
    await expect(rows).toHaveCount(1);
    expect(statuses()).toEqual([undefined, undefined, undefined, 'ignored', undefined, 'open', 'open']);

    restrictToClipViewer(members, account.circleId);
    await page.reload();
    await expect(rows).toHaveCount(1);
    await expect(boxes).toHaveCount(0);
    await expect(page.getByLabel('すべて選択')).toHaveCount(0);
    for (const action of [{ action: 'delete' }, { action: 'status', status: 'resolved' }]) {
      expect((await post({ ...action, feedbackIds: [ids[3]] })).status()).toBe(403);
    }
    expect(statuses()[3]).toBe('ignored');
  } finally {
    members.close();
    db.close();
  }
});

function restrictToClipViewer(members: DatabaseSync, circleId: string) {
  const now = Date.now();
  const group = randomUUID();
  const admin = randomUUID();
  members.prepare(`INSERT INTO users(id,email,email_verified_at,display_name,theme,status,webauthn_user_id,created_at,updated_at)
    VALUES(?,?,?,'Admin','dark','active',?,?,?)`).run(admin, admin + '@example.com', now, admin, now, now);
  members.prepare("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'admin',?)")
    .run(circleId, admin, now);
  members.prepare("UPDATE circle_members SET role='member' WHERE circle_id=? AND role='owner'").run(circleId);
  members.prepare("INSERT INTO permission_groups(id,circle_id,name,created_at,updated_at) VALUES(?,?,'Viewer',?,?)")
    .run(group, circleId, now, now);
  for (const permission of ['circle.view', 'work.view', 'clip.view']) {
    members.prepare('INSERT INTO permission_group_permissions(group_id,permission) VALUES(?,?)').run(group, permission);
  }
  members.prepare(`INSERT INTO member_permission_groups(circle_id,user_id,group_id,assigned_at)
    SELECT circle_id,user_id,?,? FROM circle_members WHERE circle_id=? AND role='member'`).run(group, now, circleId);
}

// The sister service stubs sendTestError, so run Clip's real ingestion against the same local D1.
function localClipIngest() {
  const config = JSON.parse(readFileSync('dist/releasekit_account/wrangler.e2e.json', 'utf8'));
  const binding = config.d1_databases.find((item: { binding: string }) => item.binding === 'CLIP_DB');
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { storeErrorEvent } from '@service-arito/clip-core/worker';
        export default {
          async fetch(request, env) {
            const { scope, name } = await request.json();
            return Response.json(await storeErrorEvent(env, scope, {
              engine: 'web', reporterId: '00000000000000000000000000000001', error: { name, message: name + ' failure' }
            }));
          }
        };
      `,
    },
    bundle: true, format: 'esm', write: false, platform: 'browser',
  });
  return new Miniflare(convertV4MiniflareOptions({
    resourcePersistencePath: path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results', 'state/v3'),
    workers: [{
      name: 'clip-ingest', modules: true, script: bundle.outputFiles[0]!.text,
      compatibilityDate: '2026-12-01',
      bindings: { APP_ORIGIN: 'https://clip.test', TOKEN_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64url') },
      d1Databases: { DB: binding.database_id },
    }],
  }));
}

test('Clip merge preserves recurrences, supports detail URLs and rejects out-of-scope issues', async ({ page, account }) => {
  const ingest = localClipIngest();
  const db = openTestDatabase('error_issues');
  const members = openTestDatabase('circle_members');
  const scope = { circleId: account.circleId, projectId: account.workId };
  const submit = async (name: string, project = scope) => {
    const response = await ingest.dispatchFetch('https://clip.test/', {
      method: 'POST', body: JSON.stringify({ scope: project, name }),
    });
    expect(response.status).toBe(200);
    return (await response.json() as { issueId: string }).issueId;
  };
  const list = '/app/clip/projects/' + account.workId + '/issues';
  const query = '?circle=' + account.circleId + '&work=' + account.workId + '&from=account';
  const api = '/api/v1/clip/projects/' + account.workId + '/issues/merge';
  const merge = (targetIssueId: string, sourceIssueIds: string[]) => page.request.post(api, {
    headers: { Origin: new URL(page.url()).origin }, data: { targetIssueId, sourceIssueIds },
  });
  const issue = (id: string) => db.prepare('SELECT * FROM error_issues WHERE id=?').get(id);
  try {
    const target = await submit('SaveError');
    expect(await submit('SaveError')).toBe(target);
    const source = await submit('WriteError');
    expect(source).not.toBe(target);
    db.prepare("UPDATE error_issues SET note=? WHERE id=?").run('保存時', target);
    db.prepare("UPDATE error_issues SET note=? WHERE id=?").run('書き込み時', source);
    expect((await merge(target, [target])).status()).toBe(422);
    for (const foreign of [
      await submit('OtherWork', { ...scope, projectId: randomUUID() }),
      await submit('OtherCircle', { circleId: randomUUID(), projectId: randomUUID() }),
      randomUUID(),
    ]) {
      const before = [target, source, foreign].map(issue);
      expect((await merge(target, [source, foreign])).status()).toBe(404);
      expect([target, source, foreign].map(issue)).toEqual(before);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(list + query);
    const all = page.getByRole('checkbox', { name: 'すべて選択' });
    await all.check();
    const bulk = page.getByRole('group', { name: '一括操作' });
    await bulk.getByRole('button', { name: '統合', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'エラーを統合' });
    await expect(dialog.getByRole('radio')).toHaveCount(2);
    await dialog.getByRole('button', { name: '2件を統合する' }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('issue')).toBe(target);
    expect(issue(target)).toMatchObject({
      occurrence_count: 3, event_count: 3, affected_users_count: 1, note: '保存時\n\n書き込み時',
    });
    expect(issue(source)).toBeUndefined();
    db.prepare("UPDATE error_issues SET status='resolved',resolved_at=? WHERE id=?").run(Date.now(), target);
    expect(await submit('WriteError')).toBe(target);
    expect(issue(target)).toMatchObject({ occurrence_count: 4, status: 'open', resolved_at: null });

    const third = await submit('DiskError');
    await page.goto(list + '/' + third + query);
    const detailAction = page.getByRole('button', { name: '別のエラーへ統合' });
    await detailAction.click();
    const detail = page.getByRole('dialog', { name: '別のエラーへ統合' });
    const confirm = detail.getByRole('button', { name: 'このエラーへ統合する' });
    await expect(confirm).toBeDisabled();
    await detail.getByRole('textbox').fill(new URL(list + '/' + target + query, page.url()).href);
    await expect(detail).toContainText('4回');
    await confirm.click();
    await expect(page).toHaveURL(list + '/' + target + query);
    expect(issue(target)?.occurrence_count).toBe(5);
    expect(issue(third)).toBeUndefined();

    const survivor = await submit('FileError');
    expect((await merge(survivor, [target, target, survivor])).status()).toBe(200);
    expect(await submit('WriteError')).toBe(survivor);
    expect(issue(survivor)).toMatchObject({ occurrence_count: 7, affected_users_count: 1 });

    const fourth = await submit('ReadError');
    restrictToClipViewer(members, account.circleId);
    await page.goto(list + query);
    await all.check();
    await expect(bulk).toContainText('2件選択');
    await expect(bulk.getByRole('button', { name: '統合' })).toHaveCount(0);
    await page.goto(list + '/' + survivor + query);
    await expect(page.getByRole('button', { name: /AI コピー/ }).first()).toBeVisible();
    await expect(detailAction).toHaveCount(0);
    expect((await merge(survivor, [fourth])).status()).toBe(403);
    expect(issue(fourth)?.occurrence_count).toBe(1);
  } finally {
    members.close();
    db.close();
    await ingest.dispose();
  }
});
