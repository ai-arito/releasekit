/// <reference types="vite/client" />
/// <reference path="../../worker-configuration.d.ts" />
import { expect, test } from '@playwright/test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readBannerWorkSummary } from '../../../../packages/banner-core/src/navigation';
import { readClipWorkSummary } from '../../../../packages/clip-core/src/unified-read';
import { readWorkSummary } from '../../../../packages/logset-core/src/unified-read';

test('work summaries preserve target order, circle scope, duplicates and time boundaries', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'summary', modules: true, script: 'export default {}', d1Databases: ['DB'] }] }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec(`
      CREATE TABLE banners(id TEXT PRIMARY KEY, circle_id TEXT, work_id TEXT, scope TEXT, paused INTEGER, starts_at INTEGER, ends_at INTEGER);
      CREATE TABLE banner_variants(banner_id TEXT, locale TEXT);
      CREATE TABLE work_language_settings(work_id TEXT, circle_id TEXT, locales_json TEXT);
      INSERT INTO banners VALUES ('live','a','x','work',0,10,NULL),('next','a','x','work',0,11,12),('past','a','x','work',0,NULL,10),('paused','a','x','work',1,NULL,NULL),('hidden','a','x','work',0,NULL,NULL);
      INSERT INTO banner_variants VALUES ('live','ja'),('live','en'),('next','ja'),('past','ja'),('paused','ja'),('hidden','en');
      CREATE TABLE project_settings(project_id TEXT PRIMARY KEY, circle_id TEXT);
      CREATE TABLE error_issues(project_id TEXT, circle_id TEXT, status TEXT);
      INSERT INTO project_settings VALUES ('y','a');
      INSERT INTO error_issues VALUES ('x','a','open'),('x','a','open'),('x','a','resolved');
      CREATE TABLE changelog_outputs(id TEXT PRIMARY KEY, circle_id TEXT, work_id TEXT, primary_locale TEXT);
      CREATE TABLE changelog_entries(id TEXT, output_id TEXT, version TEXT, status TEXT, published_at INTEGER, created_at INTEGER, update_type TEXT, release_channel TEXT);
      INSERT INTO changelog_outputs VALUES ('out','a','x','ja-JP');
      CREATE TABLE changelog_entry_localizations(entry_id TEXT, locale TEXT, title TEXT);
      INSERT INTO changelog_entry_localizations VALUES ('1','ja-JP','体験版'),('2','en','Full'),('2','ja-JP','製品版');
      INSERT INTO changelog_entries VALUES ('1','out','v1','published',10,1,'fix','beta'),('2','out','v2','published',11,2,'feature','stable'),('3','out','v3','published',12,3,NULL,NULL),('4','out','v4','published',13,4,NULL,NULL),('5','out','v5','draft',14,5,NULL,NULL);
    `.trim());
    const x = { circleId: 'a', workId: 'x' };
    const other = { circleId: 'b', workId: 'x' };
    const y = { circleId: 'a', workId: 'y' };
    const targets = [other, x, y, x];
    const request = <P extends 'banner.view' | 'clip.view' | 'logset.view'>(permission: P) => ({
      targets, asOf: 10, authorization: {
        account: { id: 'user' },
        circles: ['a', 'b'].map(id => ({ id, permissions: [permission], works: [{ id: 'x' }, { id: 'y' }] })),
      },
    });
    const exact = (value: number) => ({ value, precision: 'exact' });
    const banner = (n: number) => ({ status: 'ready', value: { live: exact(n), scheduled: exact(n) } });
    const clip = (n: number) => ({ status: 'ready', value: { attention: exact(n), unresolved: exact(n) } });
    const latest = { version: 'v1', publishedAt: 10, title: '体験版', updateType: 'fix', channel: 'beta' };
    const next = { version: 'v2', publishedAt: 11, title: '製品版', updateType: 'feature', channel: 'stable' };
    const release = { status: 'ready', value: { latest, next, publishedCount: exact(1), scheduledCount: exact(3),
      recent: [{ ...next, state: 'scheduled' },
        { version: 'v3', publishedAt: 12, title: null, updateType: null, channel: null, state: 'scheduled' },
        { ...latest, state: 'published' }] } };
    const unused = { status: 'not-used' };
    const expected = (...states: unknown[]) => targets.map((target, i) => ({ ...target, summary: states[i] }));
    const auth = request('clip.view').authorization;
    expect((await readBannerWorkSummary(db, request('banner.view'))).works).toEqual(expected(banner(0), banner(1), banner(0), banner(1)));
    expect((await readClipWorkSummary(db, auth, targets)).works).toEqual(expected(unused, clip(2), clip(0), clip(2)));
    expect((await readWorkSummary(db, request('logset.view'))).works).toEqual(expected(unused, release, unused, release));
    await expect(readClipWorkSummary(db, auth, [x, { ...y, circleId: 'b' }])).rejects.toMatchObject({ status: 404 });
    const denied = [x, { circleId: 'b', workId: 'z' }];
    await expect(readClipWorkSummary(db, auth, denied)).rejects.toMatchObject({ status: 403 });
    await expect(readBannerWorkSummary(db, { ...request('banner.view'), targets: denied })).rejects.toMatchObject({ status: 403 });
    await expect(readWorkSummary(db, { ...request('logset.view'), targets: denied })).rejects.toMatchObject({ status: 403 });
    await db.exec('DROP TABLE error_issues');
    expect((await readClipWorkSummary(db, auth, [x])).works[0]?.summary).toEqual({ status: 'failed', code: 'SERVICE_UNAVAILABLE', retryable: true });
  } finally {
    await mf.dispose();
  }
});

test('Clip isolates a broken work and bounds retries during an outage', async () => {
  const targets = Array.from({ length: 100 }, (_, i) => ({ circleId: 'a', workId: String(i) }));
  const auth = {
    account: { id: 'user' },
    circles: [{ id: 'a', permissions: ['clip.view'] as const, works: targets.map(t => ({ id: t.workId })) }],
  };
  let calls = 0;
  const db = (fail: (ids: string[]) => boolean, foreignId?: string) => ({
    prepare: () => ({
      bind: (json: string) => ({
        all: async () => {
          calls++;
          const ids = (JSON.parse(json) as typeof targets).map(t => t.workId);
          if (fail(ids)) throw new Error('D1 unavailable');
          return { results: ids.map(id => ({ circle_id: id === foreignId ? 'b' : 'a', open_count: Number(id) })) };
        },
      }),
    }),
  } as unknown as D1Database);
  const healthy = await readClipWorkSummary(db(() => false), auth, targets);
  expect(calls).toBe(1);
  calls = 0;
  const broken = db(ids => ids.includes('63'));
  const failed = { status: 'failed', code: 'SERVICE_UNAVAILABLE', retryable: true };
  const partial = await readClipWorkSummary(broken, auth, targets);
  expect(partial.works).toEqual(healthy.works.map(w => w.workId === '63' ? { ...w, summary: failed } : w));
  expect(calls).toBeLessThanOrEqual(15);
  calls = 0;
  const both = await readClipWorkSummary(db(ids => ids.includes('12') || ids.includes('63')), auth, targets);
  expect(both.works).toEqual(healthy.works.map(w => ['12', '63'].includes(w.workId) ? { ...w, summary: failed } : w));
  expect(both.works.filter(w => w.summary.status === 'ready')).toHaveLength(98);
  expect(calls).toBeLessThanOrEqual(28);
  calls = 0;
  const sparse = await readClipWorkSummary(db(ids => ids.some(id => id !== '72')), auth, targets);
  expect(sparse.works).toEqual(healthy.works.map(w => w.workId === '72' ? w : { ...w, summary: failed }));
  expect(calls).toBeLessThanOrEqual(200);
  const duplicates = [targets[63]!, targets[0]!, targets[63]!, targets[1]!];
  expect((await readClipWorkSummary(broken, auth, duplicates)).works.map(w => w.summary.status))
    .toEqual(['failed', 'ready', 'failed', 'ready']);
  calls = 0;
  const outage = await readClipWorkSummary(db(() => true), auth, targets);
  expect(outage.works).toEqual(targets.map(t => ({ ...t, summary: failed })));
  expect(calls).toBeLessThanOrEqual(4);
  calls = 0;
  const denied = { ...auth, circles: [] };
  await expect(readClipWorkSummary(broken, denied, targets)).rejects.toMatchObject({ status: 403 });
  expect(calls).toBe(0);
  await expect(readClipWorkSummary(db(ids => ids.includes('63'), '12'), auth, targets)).rejects.toMatchObject({ status: 404 });
  calls = 0;
  const controller = new AbortController();
  const cancelled = db(() => { controller.abort(); return true; });
  await expect(readClipWorkSummary(cancelled, auth, targets, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(calls).toBe(1);
  calls = 0;
  const duringSplit = new AbortController();
  const interrupted = db(() => {
    if (calls === 2) duringSplit.abort();
    return true;
  });
  await expect(readClipWorkSummary(interrupted, auth, targets, duringSplit.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(calls).toBe(2);
});
