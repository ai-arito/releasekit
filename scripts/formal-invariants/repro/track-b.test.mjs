import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

function loadTS(path, extraExportsString = '') {
  const entry = resolve(path);
  const { outputFiles } = buildSync({
    stdin: {
      contents: readFileSync(entry, 'utf8') + '\n' + extraExportsString,
      resolveDir: dirname(entry), sourcefile: path, loader: path.endsWith('tsx') ? 'tsx' : 'ts',
    },
    loader: { '.css': 'text' }, external: ['cloudflare:workers'],
    platform: 'node', format: 'cjs', jsx: 'automatic', bundle: true, write: false,
    alias: Object.fromEntries(['clip', 'li1', 'logset', 'banner'].map(service =>
      ['@service-arito/' + service + '-core', resolve('packages/' + service + '-core/src')])),
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, id =>
    id === 'cloudflare:workers' ? { exports: {} } : createRequire(entry)(id));
  return mod.exports;
}

function dbFor(service) {
  const db = new DatabaseSync(':memory:');
  const dir = service === 'clip' ? 'apps/clip/database/migrations' : 'apps/' + service + '/migrations';
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) {
    db.exec(readFileSync(resolve(dir, file), 'utf8'));
  }
  return db;
}

function d1(db) {
  function prepare(sql, params = []) {
    function execute() {
      const bindings = [];
      let index = 0;
      const query = sql.replace(/'(?:''|[^'])*'|\?(\d*)/g, (token, number) => {
        if (token.startsWith("'")) return token;
        const slot = number ? Number(number) : index + 1;
        index = Math.max(index, slot);
        bindings.push(params[slot - 1]);
        return '?';
      });
      const stmt = db.prepare(query);
      const results = stmt.all(...bindings);
      const meta = db.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get();
      return { success: true, results, meta };
    }
    return {
      bind: (...values) => prepare(sql, values), execute,
      async first(key) {
        const row = execute().results[0];
        return (key ? row?.[key] : row) ?? null;
      },
      async all() { return execute(); },
      async run() { return execute(); },
    };
  }
  return {
    prepare,
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const rows = stmts.map(stmt => stmt.execute());
        db.exec('COMMIT');
        return rows;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}


test('I6: failed rotation cleanup, same debug ID, cron preserves live bytes and accounts for replacements', async t => {
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{ name: 'symbols', compatibilityDate: '2026-12-01', modules: true, script: 'export default {}', r2Buckets: ['SYMBOLS'] }] }));
  t.after(() => mf.dispose());
  const bucket = await mf.getR2Bucket('SYMBOLS');
  const { uploadSourceMap } = loadTS('packages/clip-core/src/sentry-project-store.ts');
  const { planAndRotateProjectSymbols } = loadTS('packages/clip-core/src/symbol-rotation.ts');
  const { drainR2DeletionQueue } = loadTS('apps/clip/worker/core/scheduled-cleanup.ts');
  const db = dbFor('clip');
  const env = { DB: d1(db), CLIP_SYMBOLS: bucket };
  const scope = { projectId: 'p', circleId: 'c' };
  const file = { rawText: JSON.stringify({ version: 3, sources: ['a.ts'], mappings: 'AAAA', names: [] }),
    debugId: 'alpha', objectName: 'a.js.map', release: 'v1' };
  const usage = () => db.prepare("SELECT total_bytes FROM r2_storage_usage WHERE bucket='symbols'").get().total_bytes;
  const live = () => db.prepare('SELECT r2_key FROM debug_files').get()?.r2_key;
  const queued = () => db.prepare('SELECT r2_key FROM r2_deletion_queue').get()?.r2_key;
  const first = await uploadSourceMap(env, scope, file);
  const key = live();
  let failedKeys;
  await planAndRotateProjectSymbols({
    ...env, CLIP_SYMBOLS: { async delete(keys) { failedKeys = keys; throw Error('transient'); } },
  }, {
    projectId: 'p', incomingBytes: first.sizeBytes, existingSize: 0, incomingRelease: 'v2',
    projectMaxBytes: first.sizeBytes, globalMaxBytes: 100000, globalReserveBytes: first.sizeBytes,
  });
  assert.deepEqual(failedKeys, [key]);
  assert.equal(live(), undefined);
  assert.equal(queued(), key);
  await uploadSourceMap(env, scope, file);
  const fresh = live();
  assert.notEqual(fresh, key);
  assert.equal(usage(), 2 * first.sizeBytes);
  await drainR2DeletionQueue(env);
  assert.equal(await bucket.head(key), null);
  assert.ok(await bucket.head(fresh));
  assert.equal(usage(), first.sizeBytes);

  const stale = () => db.prepare("INSERT INTO r2_deletion_queue(bucket,r2_key,enqueued_at,size_bytes) VALUES ('symbols',?,1,?)")
    .run(fresh, first.sizeBytes);
  await uploadSourceMap({ ...env, CLIP_SYMBOLS: {
    head: k => bucket.head(k), put: () => assert.fail('duplicate PUT'),
  } }, scope, file);
  assert.equal(live(), fresh);
  assert.equal(queued(), undefined);
  stale();
  assert.deepEqual(await drainR2DeletionQueue(env), { deletedCount: 0 });
  assert.equal(queued(), undefined);
  assert.ok(await bucket.head(fresh));
  assert.equal(usage(), first.sizeBytes);

  stale();
  await uploadSourceMap(env, scope, file);
  const renewed = live();
  assert.notEqual(renewed, fresh);
  assert.equal(await bucket.head(fresh), null);
  assert.equal(queued(), undefined);
  assert.equal(usage(), first.sizeBytes);

  const larger = { ...file, rawText: file.rawText.replace('a.ts', 'larger.ts') };
  const second = await uploadSourceMap(env, scope, larger);
  const replaced = live();
  assert.notEqual(replaced, renewed);
  assert.equal(await bucket.head(renewed), null);
  assert.equal(usage(), second.sizeBytes);
  await uploadSourceMap({ ...env, CLIP_SYMBOLS: {
    put: (...args) => bucket.put(...args), async delete() { throw Error('transient'); },
  } }, scope, file);
  assert.equal(queued(), replaced);
  assert.equal(db.prepare('SELECT size_bytes FROM r2_deletion_queue').get().size_bytes, second.sizeBytes);
  assert.equal(usage(), first.sizeBytes + second.sizeBytes);
  await drainR2DeletionQueue(env);
  assert.equal(await bucket.head(replaced), null);
  assert.ok(await bucket.head(live()));
  assert.equal(usage(), first.sizeBytes);
  const missing = live();
  await bucket.delete(missing);
  await uploadSourceMap(env, scope, file);
  assert.notEqual(live(), missing);
  assert.ok(await bucket.head(live()));
  assert.equal(usage(), first.sizeBytes);

  const previous = live();
  db.exec("CREATE TRIGGER abort_swap BEFORE UPDATE ON debug_files BEGIN SELECT RAISE(ABORT, 'swap failed'); END");
  await assert.rejects(uploadSourceMap(env, scope, larger), /swap failed/);
  assert.equal(live(), previous);
  assert.deepEqual((await bucket.list()).objects.map(row => row.key), [previous]);
  assert.equal(usage(), first.sizeBytes);
  db.close();
});

async function replayI7(ignore) {
  const { enqueueOrProcessSentryPayload, handleIngestQueueBatch } = loadTS("packages/clip-core/src/sentry-ingest-store.ts");
  const { updateIssue } = loadTS("packages/clip-core/src/sentry-issues-store.ts");
  const db = dbFor("clip");
  const DB = d1(db);
  const scope = { circleId: "circle", projectId: "project" };
  const pending = [];
  const waitUntil = p => pending.push(p);
  const raw = new Map();
  const queue = [];
  const env = {
    DB, TOKEN_ENCRYPTION_KEY: "A".repeat(43), CLIP_DAILY_STORED_EVENT_LIMIT: ignore ? "2" : "1",
    CLIP_INGEST_RAW: {
      async put(key, bytes) { raw.set(key, bytes); },
      async get(key) {
        const bytes = raw.get(key);
        return { size: bytes.length, arrayBuffer: async () => bytes.slice().buffer };
      },
      async delete(key) { raw.delete(key); },
    },
    CLIP_INGEST_QUEUE: { async send(payload) { queue.push(payload); } },
  };
  const ingest = id => enqueueOrProcessSentryPayload(env, scope, "sentry_store",
    new TextEncoder().encode(JSON.stringify({
      event_id: id.repeat(32), message: "same failure", platform: "javascript",
      padding: id === "1" ? "" : "x".repeat(131073),
    })), { contentType: "application/json", waitUntil });
  try {
    const first = await ingest("1");
    assert.equal(first.queued, false);
    assert.equal((await ingest("2")).queued, true);
    const status = () => db.prepare("SELECT status FROM error_issues WHERE id = ?").get(first.issueId).status;
    assert.equal(status(), "open");
    const stored = () => db.prepare("SELECT count(*) AS n FROM error_events").get().n;
    const used = () => db.prepare("SELECT used_units FROM resource_daily_budgets WHERE metric='stored_events'").get().used_units;
    assert.equal(used(), ignore ? 2 : 1);
    assert.equal(stored(), 1);
    const trace = [];
    const wrapped = {
      ...DB,
      async batch(stmts) {
        const before = stored();
        const observed = status();
        const result = await DB.batch(stmts);
        const snapshot = result.flatMap(row => row.results).find(row => row.id === first.issueId && row.status === "open");
        if (snapshot) {
          trace.push("readIssue");
          if (ignore) {
            const updated = await updateIssue(DB, scope, first.issueId, { status: "ignored" });
            assert.equal(updated.status, "ignored");
            trace.push("readForIgnore", "ignore");
          }
        }
        if (stored() > before) {
          assert.equal(observed, ignore ? "ignored" : "open");
          assert.equal(status(), observed);
          trace.push("commitIssueAndEvent");
        }
        return result;
      },
    };
    let ack = false;
    await handleIngestQueueBatch({ messages: [{
      body: queue[0], ack() { ack = true; }, retry() { assert.fail("queue retry"); },
    }] }, { ...env, DB: wrapped }, { waitUntil });
    await Promise.all(pending);
    assert.ok(ack);
    assert.deepEqual(trace, ignore
      ? ["readIssue", "readForIgnore", "ignore", "commitIssueAndEvent"]
      : []);
    assert.equal(raw.size, 0);
    assert.equal(status(), ignore ? "ignored" : "open");
    assert.equal(stored(), ignore ? 2 : 1);
    assert.equal(used(), ignore ? 2 : 1);
  } finally {
    db.close();
  }
}
test("I7-ignore: stale fingerprint owner preserves ignore", () => replayI7(true));
test("I7-stored: full daily stored_events budget discards heavy event", () => replayI7(false));



async function replayI8(cron) {
  const { updateLink } = loadTS('packages/li1-core/src/links.ts');
  const { publicRedirect } = loadTS('apps/li1/worker/public-redirect.ts');
  const { applyDueLinkSchedules } = loadTS('packages/li1-core/src/link-controls.ts');
  const db = dbFor('li1');
  const DB = d1(db);
  const circle = '11111111-1111-4111-8111-111111111111';
  const scheduled = 'https://example.com/sale';
  const manual = 'https://example.com/manual';
  db.prepare(`INSERT INTO links (id, code, circle_id, destination_url, created_by_user_id, created_at, updated_at)
    VALUES ('1','example',?,'https://example.com/base','user',1,1)`).run(circle);
  db.prepare(`INSERT INTO link_schedules SELECT 's',id,circle_id,?,2,NULL,NULL,NULL,'user',1 FROM links`).run(scheduled);
  const runtime = { db: DB, shortOrigin: 'https://li1.example', publicOrigin: 'https://manage.example', limitOperation() {}, flushPublicCachePurges() {} };
  const auth = { account: { id: 'user' }, circles: [{ id: circle, permissions: ['link.update'], works: [] }] };
  const read = () => db.prepare('SELECT destination_url FROM links').get().destination_url;
  await updateLink(runtime, auth, { linkId: '1', destinationUrl: manual });
  assert.equal(read(), manual);
  if (cron) {
    assert.equal((await applyDueLinkSchedules(DB)).switched, 0);
    assert.equal(read(), manual);
  } else {
    const response = await publicRedirect(new Request('https://li1.example/example', {
      headers: { 'CF-Connecting-IP': '192.0.2.1' },
    }), { DB, PUBLIC_REDIRECT_LIMITER: { limit: async () => ({ success: true }) } });
    assert.equal(response.headers.get('location'), manual);
  }
  db.close();
}
test('I8-origin: manual edit followed by origin read', () => replayI8(false));
test('I8-write: manual edit followed by Cron', () => replayI8(true));

test('I9: active variant replaced during publicMedia, retired key removed before GET', async t => {
  const { publicMedia } = loadTS('packages/banner-core/src/banner-delivery.ts');
  const { updateBanner, deletePendingMedia } = loadTS('packages/banner-core/src/banner-mutations.ts');
  const { defaultLocaleForLinkedVariants } = loadTS('packages/banner-core/src/banner-shared.ts');
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{
    name: 'media', compatibilityDate: '2026-12-01', modules: true, script: 'export default {}', r2Buckets: ['MEDIA'],
  }] }));
  t.after(() => mf.dispose());
  const media = await mf.getR2Bucket('MEDIA');
  const db = dbFor('banner');
  t.after(() => db.close());
  const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  await media.put('old', bytes);
  db.exec(`INSERT INTO banners(id,scope,circle_id,work_id,priority,created_by_user_id,created_at,updated_at)
    VALUES ('00000000-0000-4000-8000-000000000000','work','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',1,'u',1,1);
    INSERT INTO banner_variants(banner_id,use_default_content,locale,destination_url,media_key,media_type,content_type,file_name,byte_size,created_at,updated_at)
    VALUES ('00000000-0000-4000-8000-000000000000',0,'ja','https://example.com/','old','image','image/png','a.png',${bytes.length},1,1)`);
  const runtime = { db: d1(db), media, resolvePublicWork: async () => ({ circleId: '00000000-0000-4000-8000-000000000001' }),
    maxMediaBytes: 10000, maxCircleMediaBytes: 100000, maxGlobalMediaBytes: 1000000,
    limitOperation() {}, flushPublicCachePurges() {}, publicOrigin: 'https://example.com' };
  const auth = { account: { id: 'u' }, circles: [{ id: '00000000-0000-4000-8000-000000000001', works: [{ id: '00000000-0000-4000-8000-000000000002',
    languageSettings: { primaryLocale: 'ja', locales: ['ja','en'] } }], permissions: ['banner.update','banner.view'] }] };
  const read = async rt => {
    const result = await publicMedia(rt, '00000000-0000-4000-8000-000000000000', 'ja', null, null);
    if (result.object) await result.object.arrayBuffer();
    return result.status;
  };
  assert.equal(await read(runtime), 200);
  const overlapping = await read({ ...runtime, media: {
    async get(key) {
      if (key !== 'old') return media.get(key);
      await updateBanner(runtime, auth, { bannerId: '00000000-0000-4000-8000-000000000000', expectedUpdatedAt: 1, variants: [{
        locale: 'ja', destinationUrl: 'https://example.com/', useDefaultContent: false,
        media: { bytes, contentType: 'image/png', fileName: 'b.png' },
      }] });
      assert.notEqual(db.prepare('SELECT media_key FROM banner_variants').get().media_key, key);
      assert.equal(db.prepare('SELECT media_key FROM media_deletions').get().media_key, key);
      await deletePendingMedia({ ...runtime, media: {
        async delete(keys) {
          assert.deepEqual(keys, [key]);
          assert.ok(db.prepare('SELECT last_attempt_at FROM media_deletions').get().last_attempt_at > 0);
          await media.delete(keys);
        },
      } });
      assert.equal(await media.head(key), null);
      return media.get(key);
    },
  } });
  assert.equal(overlapping, 200);
  assert.equal(await read(runtime), 200);
  const future = Date.now() + 60_000;
  for (const [change, nextChangeAt] of [
    ['DELETE FROM banner_variants', null],
    ['UPDATE banners SET paused = 1', null],
    ['UPDATE banners SET ends_at = 1', null],
    [`UPDATE banners SET starts_at = ${future}`, future],
    ["UPDATE banners SET circle_id = '00000000-0000-4000-8000-000000000003'", null],
    [null, null],
  ]) {
    db.exec('SAVEPOINT race');
    let gets = 0;
    const result = await publicMedia({ ...runtime, media: {
      async get() {
        gets++;
        if (change) {
          db.exec("UPDATE banner_variants SET media_key = 'replacement'");
          db.exec(change);
        }
        return null;
      },
    } }, '00000000-0000-4000-8000-000000000000', 'ja', null, null);
    assert.deepEqual(result, { status: 404, nextChangeAt }, change);
    assert.equal(gets, 1, change);
    db.exec('ROLLBACK TO race; RELEASE race');
  }
  assert.throws(() => defaultLocaleForLinkedVariants([{locale:'ja', useDefaultContent:true}], {primaryLocale:'ja'}),
    { code: 'DEFAULT_VARIANT_CANNOT_LINK' });
});

test('I9: media freshness fits the remaining publication time', () => {
  const { secondsUntil, MEDIA_TTL_SECONDS } = loadTS('packages/banner-core/src/banner-cache.ts');
  const current = 1999;
  for (const [remaining, expected] of [[0, 0], [1, 0], [999, 0], [1000, 1], [1001, 1]]) {
    const ttl = secondsUntil(current + remaining, current, MEDIA_TTL_SECONDS);
    assert.equal(ttl, expected);
    assert.ok(ttl * 1000 <= remaining);
  }
  assert.equal(secondsUntil(null, current, MEDIA_TTL_SECONDS), MEDIA_TTL_SECONDS);
});

test('I10-snapshot: batched origin read excludes a release hidden before publication', async () => {
  const { buildOutputRow, saveEntry, updateOutputSettingsAtPublicationRevision } =
    loadTS('packages/logset-core/src/changelogs.ts',
      'export { buildOutputRow, saveEntry, updateOutputSettingsAtPublicationRevision };');
  const { loadPublicChangelogFromDb } = loadTS('packages/logset-core/src/public-changelog.ts');
  const sqlite = dbFor('logset');
  try {
    const db = d1(sqlite);
    const runtime = { db, limitOperation: async () => {}, flushPublicCachePurges() {} };
    const settings = { primaryLocale: 'ja', locales: ['ja', 'en'], optionalFields: [],
      updateTypes: ['fix'], hiddenPublicUpdateTypes: [] };
    const output = buildOutputRow({ circle: { id: 'c', name: 'Circle' }, work: { id: 'w', name: 'Work' } },
      'author', settings, 1);
    sqlite.exec(`
      INSERT INTO work_language_receipts
        (work_id, circle_id, revision, primary_locale, locales_json, payload_hash, write_active, applied_at)
      VALUES ('w', 'c', 0, 'ja', '["ja","en"]', lower(hex(zeroblob(32))), 1, 1);
    `);
    const fields = Object.keys(output);
    sqlite.prepare(`INSERT INTO changelog_outputs (${fields.join(',')}) VALUES (${fields.map(() => '?')})`)
      .run(...Object.values(output));
    sqlite.exec('UPDATE work_language_receipts SET write_active = 0');
    const input = { version: '1', publishedAt: 2, updateType: 'fix',
      localizations: [{ locale: 'ja', content: '修正' }] };
    await saveEntry(runtime, 'author', output, { ...input, status: 'draft' });
    const draft = sqlite.prepare('SELECT * FROM changelog_entries').get();
    const original = sqlite.prepare('SELECT * FROM changelog_outputs').get();
    const read = connection => loadPublicChangelogFromDb(connection, output.public_id, 3, {});
    assert.equal((await read(db)).value.entries.length, 0);
    const steps = [];
    const overlapping = await read({
      ...db,
      async batch(statements) {
        steps.push('prepareRead');
        await updateOutputSettingsAtPublicationRevision(db, original,
          { ...settings, hiddenPublicUpdateTypes: ['fix'] }, Date.now());
        steps.push('hide');
        assert.equal((await read(db)).value.entries.length, 0);
        await saveEntry(runtime, 'author', original, { ...input, status: 'published' }, draft);
        steps.push('publish');
        assert.equal((await read(db)).value.entries.length, 0);
        steps.push('readSnapshot');
        return db.batch(statements);
      },
    });
    steps.push('project');
    assert.deepEqual(steps, ['prepareRead', 'hide', 'publish', 'readSnapshot', 'project']);
    assert.deepEqual(overlapping.value.entries, []);
    assert.equal((await read(db)).value.entries.length, 0);
  } finally {
    sqlite.close();
  }
});



import symbols from '../models/clip-symbols.mjs';
import ingest from '../models/clip-ingest.mjs';
import schedule from '../models/li1-schedule.mjs';
import media from '../models/banner-media.mjs';
import publish from '../models/logset-publish.mjs';

function canonical(_, value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value;
}

function explore(model, actions) {
  const queue = [];
  const seen = new Set();
  const failures = {};
  function visit(state, path) {
    const key = JSON.stringify(state, canonical);
    if (seen.has(key)) return;
    seen.add(key);
    assert.ok(seen.size <= model.bounds.maxStates && path.length <= model.bounds.maxDepth,
      model.id + ' incomplete search');
    queue.push({ state, path });
  }
  for (const initial of model.initialStates()) visit(initial, []);
  for (const { state, path } of queue) {
    for (const inv of model.invariants) {
      if (!inv.check(state)) failures[inv.id] ??= path.join(' ');
    }
    for (const action of actions) {
      if (!action.enabled(state)) continue;
      const result = action.step(state);
      for (const next of Array.isArray(result) ? result : [result]) visit(next, [...path, action.name]);
    }
  }
  return { states: seen.size, failures };
}

for (const model of [symbols, ingest, schedule, media, publish]) {
  test(model.id + ' exhaustive bounded BFS and negative controls', t => {
    for (const ref of model.codeRefs) {
      const [, file, start, end = start] = ref.match(/^(.+):(\d+)(?:-(\d+))?$/);
      assert.ok(Number(start) > 0 && Number(end) >= Number(start) &&
        Number(end) <= readFileSync(file, 'utf8').trimEnd().split('\n').length, ref);
    }
    const { states, failures } = explore(model, model.actions);
    t.diagnostic(JSON.stringify({ states, failures }));
    assert.deepEqual(failures, {});
    const killed = new Set();
    for (const { actions, targetInvariantId: id } of model.mutants ?? []) {
      assert.ok(!(id in failures));
      const witness = explore(model, actions).failures[id];
      assert.ok(witness, 'surviving mutant for ' + id);
      t.diagnostic(id + ' mutant: ' + witness);
      killed.add(id);
    }
    for (const inv of model.invariants) assert.ok(inv.id in failures || killed.has(inv.id), inv.id);
  });
}
