import assert from 'node:assert/strict';
import { after } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { core, root, forAll, text } from '../edge-pbt.mjs';

function migrated(service) {
  const db = new DatabaseSync(':memory:');
  after(() => db.close());
  const dir = root + 'apps/' + service + '/migrations/';
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(dir + file, 'utf8'));
  }
  function prepare(sql, args = []) {
    const execute = () => {
      const results = db.prepare(sql).all(...args);
      return { results, success: true, meta: db.prepare('SELECT changes() AS changes').get() };
    };
    return { bind: (...values) => prepare(sql, values), execute,
      async first() { return execute().results[0] ?? null; } };
  }
  return { db, prepare, async batch(statements) {
    db.exec('BEGIN');
    try {
      const result = statements.map(stmt => stmt.execute());
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } };
}

const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
const uuid = r => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', () => r(16).toString(16));
const { forwardedLocation } = core('li1-core/src/forward-query');
const { LINK_CODE_PATTERN } = core('li1-core/src/link-code');
const { linkCacheTag, circleCacheTag } = core('li1-core/src/link-cache');
const { authorizedExistingLink } = core('li1-core/src/links');
const links = migrated('li1');

forAll('F13 8c496c3e preserve destination keys and append new pairs in order',
  r => ({ a: text(r, 7), b: text(r, 4), v: text(r, 10), pairs: Array.from({ length: r(10) }, () => [text(r, 1), text(r, 4)]) }),
  ({ a, b, v, pairs }) => {
    const fixed = new URLSearchParams([[a, v], [a, '2']]);
    const visitor = new URLSearchParams([[a, '3'], [b, v], ...pairs, [b, '4']]);
    const url = new URL(forwardedLocation('https://example.org/p?' + fixed + '#frag', visitor));
    assert.deepEqual([...url.searchParams], [...fixed, ...[...visitor].filter(([key]) => !fixed.has(key))]);
    assert.equal(url.hash, '#frag');
  });

forAll('F13 8c496c3e seven-character codes have unambiguous tags',
  r => ({ code: text(r, 7, letters), id: uuid(r) }), ({ code, id }) => {
    assert.ok(LINK_CODE_PATTERN.test(code));
    assert.equal(linkCacheTag(code), 'li1-link-' + Buffer.from(code).toString('hex'));
    assert.equal(circleCacheTag(id.toUpperCase()), 'li1-circle-' + id);
    for (const bad of [code.slice(1), code + 'x', code.slice(1) + '/']) {
      assert.ok(!LINK_CODE_PATTERN.test(bad));
      assert.throws(() => linkCacheTag(bad), /Invalid fixed-link/);
    }
  });

forAll('F14 924550c5 identical not-found errors across circle boundaries',
  r => ({ id: uuid(r), missing: uuid(r), circle: uuid(r), other: uuid(r) }),
  async ({ id, missing, circle, other }) => {
    links.db.prepare("INSERT INTO links(id,code,circle_id,destination_url,created_by_user_id,created_at,updated_at) VALUES (?,'example',?,'https://example.org','u',1,1)").run(id, circle);
    try {
      const lookup = (owner, key) => authorizedExistingLink(links, {
        circles: [{ id: owner, permissions: ['link.update'], works: [] }],
      }, key, 'link.update');
      assert.equal((await lookup(circle, id)).existing.id, id);
      const error = async key => lookup(other, key).then(() => assert.fail('unexpected result'),
        e => ({ ...e, message: e.message }));
      const absent = await error(missing);
      assert.equal(absent.status, 404);
      assert.equal(absent.code, 'LINK_NOT_FOUND');
      assert.deepEqual(await error(id), absent);
    } finally { links.db.prepare('DELETE FROM links WHERE id=?').run(id); }
  });

const tags = core('banner-core/src/banner-cache');
const { circleScopeForPermission } = core('banner-core/src/banner-shared');
const { variantMetadata, bannerLi1LinksQuerySchema } = core('banner-core/src/form-parsing', 'export { variantMetadata };');
const { MAX_MEDIA_BYTES } = core('banner-core/src/banner-limits');

forAll('F15 56e7e83a 08a5be12 712e42e5 scoped banner access and tag identity',
  r => ({ id: uuid(r), other: uuid(r), ttl: 1 + r(600), delta: r(1000000) }),
  ({ id, other, ttl, delta }) => {
    for (const tag of [tags.circleBannerCacheTag, tags.workBannerCacheTag, tags.bannerMediaCacheTag]) {
      assert.ok(tag(id.toUpperCase()).endsWith(id.replaceAll('-', '')));
      assert.throws(() => tag(id + '!'), /Invalid banner/);
    }
    const seconds = tags.secondsUntil(delta, 1000, ttl);
    const remaining = Math.max(0, delta - 1000);
    assert.ok(Number.isInteger(seconds) && seconds >= 0 && seconds <= ttl);
    assert.ok(seconds * 1000 <= remaining);
    assert.ok(seconds === ttl || (seconds + 1) * 1000 > remaining);
    const circle = { id, works: [{ id: other }], permissions: ['banner.view'] };
    const access = workScoped => circleScopeForPermission({ circles: [{ ...circle, workScoped }] }, id, 'banner.view');
    assert.equal(access(false).id, id);
    assert.throws(() => access(true), { status: 403, code: 'WORK_SCOPE_RESTRICTED' });
  });

forAll('F15 0d0086d4 e39320ff strict fields and combined file size before upload',
  r => ({ id: uuid(r), key: text(r, 8), n: r(MAX_MEDIA_BYTES), limit: r(110) }),
  ({ id, key, n, limit }) => {
    const valid = { circleId: id, limit };
    assert.equal(bannerLi1LinksQuerySchema.safeParse(valid).success, limit > 0 && limit <= 100);
    assert.ok(!bannerLi1LinksQuerySchema.safeParse({ circleId: id, ['extra' + key]: true }).success);
    const form = new FormData();
    const variants = ['ja', 'en'].map(locale => ({ locale, useDefaultContent: false, destinationUrl: 'https://example.org' }));
    form.set('variants', JSON.stringify(variants));
    function fileSize(locale, size) {
      const file = new File([], 'f.png');
      Object.defineProperty(file, 'size', { value: size });
      form.set('media:' + locale, file);
    }
    fileSize('ja', n);
    fileSize('en', MAX_MEDIA_BYTES - n);
    assert.deepEqual(variantMetadata(form, true), variants);
    fileSize('en', MAX_MEDIA_BYTES - n + 1);
    assert.throws(() => variantMetadata(form, true), { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });

const { parsePublicPageFilter, parsePublicChangelogFilter, resolvePublicPageLocale } = core('logset-core/src/public-changelog');
const { CHANGELOG_CHANNELS, CHANGELOG_PLATFORMS, MAX_CHANGELOG_UPDATE_TYPES, missingLocales } = core('logset-core/src/changelog');
const { publicChangelogCacheTag } = core('logset-core/src/public-changelog-tag');
const { outputSettingsInputSchema } = core('logset-core/src/changelog-schema');
const { saveOutputSettings } = core('logset-core/src/changelogs');
const { renderPublicChangelogHtml } = core('logset-core/src/public-html');
const logset = migrated('logset');
logset.db.prepare(`INSERT INTO work_language_receipts VALUES ('w','c',0,NULL,'ja-JP','["ja-JP"]',?,1,1)`).run('a'.repeat(64));

forAll('F16 4498ad37 reject duplicate scalar filters, bound repeated hide/type',
  r => ({ channel: CHANGELOG_CHANNELS[r(CHANGELOG_CHANNELS.length)].value,
    platform: CHANGELOG_PLATFORMS[r(CHANGELOG_PLATFORMS.length)].value, suffix: text(r, 5, letters) }),
  ({ channel, platform, suffix }) => {
    for (const parse of [parsePublicPageFilter, parsePublicChangelogFilter]) {
      const url = new URL('https://example.org/?' + new URLSearchParams({ channel, platform }));
      assert.deepEqual(parse(url), { channel, platform });
      for (const key of ['channel', 'platform', 'unknown' + suffix]) {
        const copy = new URL(url);
        copy.searchParams.append(key, url.searchParams.get(key) ?? suffix);
        assert.equal(parse(copy), null);
      }
    }
    for (const key of ['hide', 'type']) {
      const url = new URL('https://example.org/');
      const values = Array.from({ length: MAX_CHANGELOG_UPDATE_TYPES }, (_, i) => suffix + i);
      for (const value of values) url.searchParams.append(key, value);
      assert.deepEqual(parsePublicPageFilter(url)[key], values);
      url.searchParams.append(key, suffix);
      assert.equal(parsePublicPageFilter(url), null);
    }
  });

forAll('F16 902b887a locale lookup, missing translations and public tag',
  r => ({ id: text(r, 16, letters), content: text(r, r(9)), locale: text(r, 3, 'abc') }),
  ({ id, content, locale }) => {
    const locales = ['ja', locale];
    assert.equal(resolvePublicPageLocale(locales, 'ja', locale.toUpperCase() + '-US'), locale);
    assert.equal(resolvePublicPageLocale(locales, 'ja', 'zz'), 'ja');
    assert.deepEqual(missingLocales(locales, [{ locale, content: '　' + content + '  ' }]), content.trim() ? ['ja'] : locales);
    assert.equal(publicChangelogCacheTag(id), 'logset-public-changelog-' + id);
  });

forAll('F17 3ecf9055 omitted settings preserve stored hidden types, empty clears',
  r => ({ type: text(r, 10, letters), publicId: text(r, 16, letters) }), async ({ type, publicId }) => {
    const list = JSON.stringify([type]);
    logset.db.prepare("INSERT INTO changelog_outputs(id,public_id,circle_id,circle_name,work_id,work_name,name,created_by_user_id,created_at,updated_at,update_types_json,hidden_public_update_types_json) VALUES ('o',?,'c','circle','w','work','name','u',1,1,?,?)").run(publicId, list, list);
    try {
      logset.db.exec("UPDATE work_language_receipts SET write_active=0");
      const save = input => saveOutputSettings({ db: logset, publicOrigin: 'https://example.org',
        limitOperation() {}, flushPublicCachePurges() {} },
        { circles: [{ id: 'c', works: [{ id: 'w' }], permissions: ['logset.update', 'logset.view'] }] },
        { workId: 'w', settings: outputSettingsInputSchema.parse({ updateTypes: [type], optionalFields: [], ...input }) });
      assert.deepEqual((await save({})).settings.hiddenPublicUpdateTypes, [type]);
      assert.deepEqual((await save({ hiddenPublicUpdateTypes: [] })).settings.hiddenPublicUpdateTypes, []);
    } finally {
      logset.db.exec('UPDATE work_language_receipts SET write_active=1; DELETE FROM changelog_outputs');
    }
  });

forAll('F17 4498ad37 HTML treats markup as text',
  r => ({ s: text(r, r(50), 'ab<>/"&あ'), marker: text(r, 8, letters) }), ({ s, marker }) => {
    const value = '<script>' + marker + '</script>' + s;
    const html = renderPublicChangelogHtml({ output: { workName: value, circleName: value }, hiddenPublicUpdateTypes: [],
      value: { locales: ['ja'], primaryLocale: 'ja', updateTypes: [value], entries: [{
        version: value, publishedAt: '2026-01-01', updateType: value,
        localizations: [{ locale: 'ja', title: value, content: value }],
      }] } }, { basePath: '/p/example' });
    assert.ok(!html.includes('<script>'));
    assert.ok(html.includes('&lt;script&gt;' + marker + '&lt;/script&gt;'));
  });
