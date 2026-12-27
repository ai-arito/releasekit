import { checkDestinations, loadCore } from "../../li1/tests/destination.mjs";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const here = dirname(fileURLToPath(import.meta.url));
const bannerRepo = resolve(here, "..");

function collectEsModules(rootDir, entryPath) {
  const entry = resolve(entryPath);
  const files = [];
  const walk = (dir) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (d.isFile() && full.endsWith(".js") && full !== entry) files.push(full);
    }
  };
  walk(rootDir);
  files.sort();
  return [entry, ...files].map((path) => ({ type: "ESModule", path }));
}

function splitSqlStatements(sqlText) {
  const statements = [];
  let current = [];
  let inTrigger = false;
  for (const rawLine of sqlText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("--")) continue;
    current.push(rawLine);
    const hasBegin = /\bBEGIN\b/iu.test(trimmed);
    const endsTrigger = /\bEND\s*;\s*$/iu.test(trimmed);
    if (hasBegin && !endsTrigger) {
      inTrigger = true;
      continue;
    }
    if (inTrigger) {
      if (endsTrigger) {
        inTrigger = false;
        statements.push(current.join("\n"));
        current = [];
      }
      continue;
    }
    if (trimmed.endsWith(";")) {
      statements.push(current.join("\n"));
      current = [];
    }
  }
  if (current.length > 0) {
    statements.push(current.join("\n"));
  }
  return statements.map((s) => s.trim()).filter((s) => s.length > 0);
}

async function applyMigrationsFromDir(db, migrationsDir) {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sqlText = await readFile(resolve(migrationsDir, file), "utf8");
    for (const stmt of splitSqlStatements(sqlText)) {
      await db.prepare(stmt).run();
    }
  }
}

function createEdge() {
  return new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    workers: [
      {
        name: "releasekit-banner",
        modulesRoot: resolve(bannerRepo, "dist/releasekit_banner"),
        modules: collectEsModules(resolve(bannerRepo, "dist/releasekit_banner"), resolve(bannerRepo, "dist/releasekit_banner/index.js")),
        compatibilityDate: "2026-12-01",
        compatibilityFlags: ["nodejs_compat"],
        assets: {
          directory: resolve(bannerRepo, "dist/client"),
          binding: "ASSETS",
          routerConfig: { has_user_worker: true },
        },
        d1Databases: {
          DB: "banner-pr3-sec-db",
          ACCOUNT_DB: "account-pr3-sec-db",
          LOGSET_DB: "logset-pr3-sec-db",
        },
        r2Buckets: ["MEDIA"],
        ratelimits: {
          PUBLIC_IP_LIMITER: { namespace_id: "4004", simple: { limit: 1000, period: 60 } },
          LOGSET_PUBLIC_IP_LIMITER: { namespace_id: "4005", simple: { limit: 1000, period: 60 } },
        },
        bindings: {
          APP_ORIGIN: "https://banner.releasekit.example.com",
          LOGSET_PUBLIC_ORIGIN: "https://logset.releasekit.example.com",
          ACCOUNT_ORIGIN: "https://releasekit.app",
          REDIRECT_APP_TO_ACCOUNT: "true",
        },
      },
    ],
  }));
}

test("Logset health response restricts base URLs and form submissions", async () => {
  const mf = createEdge();
  try {
    const response = await mf.dispatchFetch("https://logset.releasekit.example.com/api/health");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type"), /^application\/json/);
    const directives = response.headers.get("Content-Security-Policy").split(/;\s*/);
    assert.ok(directives.includes("base-uri 'none'"));
    assert.ok(directives.includes("form-action 'self'"));
  } finally {
    await mf.dispose();
  }
});

test("Public changelog excludes hidden update types and does not leak future publish times in browser Cache-Control", async () => {
  const mf = createEdge();
  try {
    const base = "https://logset.releasekit.example.com";
    const db = await mf.getD1Database("LOGSET_DB");
    await applyMigrationsFromDir(db, resolve(bannerRepo, "../logset/migrations"));

    const nowMs = Date.now();
    const outputId = "11111111-1111-4111-8111-111111111111";
    const publicId = "SecTestPublicId1";
    await db.prepare(
      `INSERT INTO work_language_receipts (
        work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash, write_active, applied_at
      ) VALUES ('w1', 'c1', 0, NULL, 'en-US', '["en-US"]', ?, 1, ?)`,
    ).bind("0".repeat(64), nowMs).run();
    await db.prepare(
      `INSERT INTO changelog_outputs (
        id, public_id, circle_id, circle_name, work_id, work_name, name,
        primary_locale, enabled_locales_json, update_types_json, hidden_public_update_types_json,
        optional_fields_json, publication_revision, created_by_user_id, created_at, updated_at
      ) VALUES (?, ?, 'c1', 'Circle', 'w1', 'Work', 'Public Log', 'en-US', '["en-US"]', '["Feature","InternalSecret"]', '["InternalSecret"]', '["title"]', 1, 'u1', ?, ?)`,
    ).bind(outputId, publicId, nowMs, nowMs).run();

    // Past visible entry
    await db.prepare(
      `INSERT INTO changelog_entries (
        id, output_id, version, update_type, platforms_json, release_channel, status,
        published_at, created_by_user_id, updated_by_user_id, created_at, updated_at
      ) VALUES ('e-vis-past', ?, '1.0.0', 'Feature', '[]', 'stable', 'published', ?, 'u1', 'u1', ?, ?)`,
    ).bind(outputId, nowMs - 60_000, nowMs - 60_000, nowMs - 60_000).run();
    await db.prepare(
      `INSERT INTO changelog_entry_localizations (entry_id, locale, title, content)
       VALUES ('e-vis-past', 'en-US', 'Visible release', 'Public notes here')`,
    ).run();

    // Past hidden-type entry
    await db.prepare(
      `INSERT INTO changelog_entries (
        id, output_id, version, update_type, platforms_json, release_channel, status,
        published_at, created_by_user_id, updated_by_user_id, created_at, updated_at
      ) VALUES ('e-hid-past', ?, '1.0.1-secret', 'InternalSecret', '[]', 'stable', 'published', ?, 'u1', 'u1', ?, ?)`,
    ).bind(outputId, nowMs - 30_000, nowMs - 30_000, nowMs - 30_000).run();
    await db.prepare(
      `INSERT INTO changelog_entry_localizations (entry_id, locale, title, content)
       VALUES ('e-hid-past', 'en-US', 'Secret Past Title', 'Secret past body')`,
    ).run();

    // Future hidden-type entry (must NOT leak via edge TTL or JSON/HTML)
    await db.prepare(
      `INSERT INTO changelog_entries (
        id, output_id, version, update_type, platforms_json, release_channel, status,
        published_at, created_by_user_id, updated_by_user_id, created_at, updated_at
      ) VALUES ('e-hid-future', ?, '1.0.2-secret', 'InternalSecret', '[]', 'stable', 'published', ?, 'u1', 'u1', ?, ?)`,
    ).bind(outputId, nowMs + 120_000, nowMs, nowMs).run();
    await db.prepare(
      `INSERT INTO changelog_entry_localizations (entry_id, locale, title, content)
       VALUES ('e-hid-future', 'en-US', 'Secret Future Title', 'Secret future body')`,
    ).run();

    const headers = { "CF-Connecting-IP": "203.0.113.10" };
    const jsonRes1 = await mf.dispatchFetch(`${base}/o/${publicId}.json`, { headers });
    assert.equal(jsonRes1.status, 200);
    const preflight = await mf.dispatchFetch(`${base}/o/${publicId}.json`, { method: "OPTIONS", headers });
    assert.equal(preflight.status, 204);
    for (const response of [jsonRes1, preflight]) {
      assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
      assert.equal(response.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
    }
    assert.equal(jsonRes1.headers.get("Cache-Control"), "public, max-age=900, stale-while-revalidate=3600");
    assert.equal(jsonRes1.headers.get("Cloudflare-CDN-Cache-Control"), "public, max-age=86400");
    const jsonBody = await jsonRes1.json();
    assert.deepEqual(jsonBody.updateTypes, ["Feature"]);
    assert.equal(jsonBody.entries.length, 1);
    assert.equal(jsonBody.entries[0].version, "1.0.0");

    const htmlRes1 = await mf.dispatchFetch(`${base}/p/${publicId}`, { headers });
    assert.equal(htmlRes1.status, 200);
    assert.equal(htmlRes1.headers.get("Cache-Control"), "public, max-age=900, stale-while-revalidate=3600");
    assert.equal(htmlRes1.headers.get("Cloudflare-CDN-Cache-Control"), "public, max-age=86400");
    const htmlBody1 = await htmlRes1.text();
    assert.ok(!htmlBody1.includes("InternalSecret"));
    assert.ok(!htmlBody1.includes("Secret Past Title"));
    assert.ok(!htmlBody1.includes("Secret past body"));

    // Now add a future VISIBLE scheduled entry 75s from now
    await db.prepare(
      `INSERT INTO changelog_entries (
        id, output_id, version, update_type, platforms_json, release_channel, status,
        published_at, created_by_user_id, updated_by_user_id, created_at, updated_at
      ) VALUES ('e-vis-future', ?, '1.1.0', 'Feature', '[]', 'stable', 'published', ?, 'u1', 'u1', ?, ?)`,
    ).bind(outputId, nowMs + 75_000, nowMs, nowMs).run();
    await db.prepare(
      `INSERT INTO changelog_entry_localizations (entry_id, locale, title, content)
       VALUES ('e-vis-future', 'en-US', 'Future visible title', 'Should appear later')`,
    ).run();

    const jsonRes2 = await mf.dispatchFetch(`${base}/o/${publicId}.json`, { headers });
    assert.equal(jsonRes2.status, 200);
    assert.equal(jsonRes2.headers.get("Cache-Control"), "public, max-age=900, stale-while-revalidate=3600");
    const jsonEdgeCdn = jsonRes2.headers.get("Cloudflare-CDN-Cache-Control") ?? "";
    const jsonEdgeMatch = /^public, max-age=(\d+)$/u.exec(jsonEdgeCdn);
    assert.ok(jsonEdgeMatch, `Expected edge max-age header, got ${jsonEdgeCdn}`);
    const jsonEdgeSeconds = Number(jsonEdgeMatch[1]);
    assert.ok(jsonEdgeSeconds >= 1 && jsonEdgeSeconds <= 75, `Unexpected edge max-age ${jsonEdgeSeconds}`);

    const htmlRes2 = await mf.dispatchFetch(`${base}/p/${publicId}`, { headers });
    assert.equal(htmlRes2.status, 200);
    assert.equal(htmlRes2.headers.get("Cache-Control"), "public, max-age=900, stale-while-revalidate=3600");
    const htmlEdgeCdn = htmlRes2.headers.get("Cloudflare-CDN-Cache-Control") ?? "";
    const htmlEdgeMatch = /^public, max-age=(\d+)$/u.exec(htmlEdgeCdn);
    assert.ok(htmlEdgeMatch, `Expected edge max-age header on HTML, got ${htmlEdgeCdn}`);
    const htmlEdgeSeconds = Number(htmlEdgeMatch[1]);
    assert.ok(htmlEdgeSeconds >= 1 && htmlEdgeSeconds <= 75, `Unexpected HTML edge max-age ${htmlEdgeSeconds}`);
  } finally {
    await mf.dispose();
  }
});

test("BannerWorker /public/v2/media enforces circle active works, excluded_work_ids_json, work locales, circle media purge tags", async t => {
  const circleActive = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
  const circleEmpty = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
  const workEnJa = "11111111-aaaa-4aaa-8aaa-111111111111";
  const workJaOnly = "22222222-bbbb-4bbb-8bbb-222222222222";
  const bannerAllExcluded = "33333333-cccc-4ccc-8ccc-333333333333";
  const bannerEnExcluded = "44444444-dddd-4ddd-8ddd-444444444444";
  const bannerEmptyCircle = "55555555-eeee-4eee-8eee-555555555555";
  const bannerPostDeleteUncached = "77777777-aaaa-4aaa-8aaa-777777777777";
  const mf = createEdge();
  try {
    const account = await mf.getD1Database("ACCOUNT_DB");
    await account.exec(`CREATE TABLE circles (id TEXT PRIMARY KEY, status TEXT);
CREATE TABLE works (id TEXT PRIMARY KEY, circle_id TEXT, status TEXT, primary_locale TEXT, enabled_locales_json TEXT, created_at INTEGER);`);
    await account.prepare("INSERT INTO circles VALUES (?, 'active'), (?, 'active')").bind(circleActive, circleEmpty).run();
    const base = "https://banner.releasekit.example.com";
    const bannerDb = await mf.getD1Database("DB");
    const mediaBucket = await mf.getR2Bucket("MEDIA");

    await applyMigrationsFromDir(bannerDb, resolve(bannerRepo, "migrations"));

    const nowMs = Date.now();
    const mediaBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    await mediaBucket.put("media-secret-key", mediaBytes, {
      httpMetadata: { contentType: "image/png" },
    });

    for (const [wId, locs] of [
      [workEnJa, ["ja", "en"]],
      [workJaOnly, ["ja"]],
    ]) {
      const localesJson = JSON.stringify(locs);
      await account.prepare("INSERT INTO works VALUES (?, ?, 'active', 'ja', ?, ?)")
        .bind(wId, circleActive, localesJson, nowMs).run();
      await bannerDb.prepare(
        `INSERT INTO work_language_receipts (work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash, write_active, applied_at)
         VALUES (?, ?, 0, NULL, 'ja', ?, ?, 1, ?)`,
      ).bind(wId, circleActive, localesJson, "0".repeat(64), nowMs).run();
      await bannerDb.prepare(
        "INSERT INTO work_language_settings (work_id, circle_id, primary_locale, locales_json, updated_at) VALUES (?, ?, 'ja', ?, ?)",
      ).bind(wId, circleActive, localesJson, nowMs).run();
      await bannerDb.prepare(
        "UPDATE work_language_receipts SET write_active = 0 WHERE work_id = ?",
      ).bind(wId).run();
    }

    for (const [bId, cId, excluded] of [
      [bannerAllExcluded, circleActive, [workEnJa, workJaOnly]],
      [bannerEnExcluded, circleActive, [workEnJa]],
      [bannerEmptyCircle, circleEmpty, []],
      [bannerPostDeleteUncached, circleActive, [workEnJa]],
    ]) {
      await bannerDb.prepare(
        `INSERT INTO banners (id, scope, circle_id, work_id, name, paused, priority, starts_at, ends_at, created_by_user_id, created_at, updated_at, excluded_work_ids_json)
         VALUES (?, 'circle', ?, NULL, 'Circle Banner', 0, 10, NULL, NULL, 'u1', ?, ?, ?)`,
      ).bind(bId, cId, nowMs, nowMs, JSON.stringify(excluded)).run();
      for (const loc of ["ja", "en"]) {
        await bannerDb.prepare(
          `INSERT INTO banner_variants (banner_id, locale, use_default_content, destination_url, media_key, media_type, content_type, file_name, byte_size, created_at, updated_at)
           VALUES (?, ?, 0, 'https://dest.example', 'media-secret-key', 'image', 'image/png', 'b.png', ?, ?, ?)`,
        ).bind(bId, loc, mediaBytes.byteLength, nowMs, nowMs).run();
      }
    }

    const headers = { "CF-Connecting-IP": "198.51.100.77" };
    const allExcludedRes = await mf.dispatchFetch(`${base}/public/v2/media/${bannerAllExcluded}/ja`, { headers });
    assert.equal(allExcludedRes.status, 404, "circle banner excluding all active works must return 404");

    const enExcludedEnRes = await mf.dispatchFetch(`${base}/public/v2/media/${bannerEnExcluded}/en`, { headers });
    assert.equal(enExcludedEnRes.status, 404, "circle banner excluding the only work with en enabled must return 404 for en");

    const enExcludedJaRes = await mf.dispatchFetch(`${base}/public/v2/media/${bannerEnExcluded}/ja`, { headers });
    assert.equal(enExcludedJaRes.status, 200, "circle banner with active non-excluded ja work must serve ja media");
    assert.ok((enExcludedJaRes.headers.get("Cache-Tag") ?? "").includes(`banner-media-circle-${circleActive.replaceAll("-", "")}`));

    const emptyCircleRes = await mf.dispatchFetch(`${base}/public/v2/media/${bannerEmptyCircle}/ja`, { headers });
    assert.equal(emptyCircleRes.status, 404, "circle banner in circle with zero active works must return 404");

    const published = await mf.dispatchFetch(`${base}/public/v1/works/${workJaOnly}/banners.json?locale=ja`, { headers });
    assert.equal(published.status, 200);
    assert.equal(published.headers.get("Access-Control-Allow-Origin"), "*");
    assert.equal(published.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
    assert.equal((await published.json()).banners.length, 2);
    const { mediaRoutes } = loadCore("apps/banner/worker/routes/public.ts");
    const clock = t.mock.method(Date, "now", () => nowMs);
    try {
      for (const [remaining, expected] of [[1, "0"], [999, "0"], [1000, "1, immutable"]]) {
        await bannerDb.prepare("UPDATE banners SET ends_at = ? WHERE id = ?").bind(nowMs + remaining, bannerEnExcluded).run();
        const response = await mediaRoutes.request(`/media/${bannerEnExcluded}/ja?v=1`, {}, {
          DB: bannerDb, ACCOUNT_DB: account, MEDIA: mediaBucket,
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("Cache-Control"), `public, max-age=${expected}`);
        await response.arrayBuffer();
      }
    } finally {
      clock.mock.restore();
    }
    await account.prepare("UPDATE works SET status = 'deleted' WHERE id = ?").bind(workJaOnly).run();
    const afterLastEligibleWorkDeletedRes = await mf.dispatchFetch(`${base}/public/v2/media/${bannerPostDeleteUncached}/ja`, { headers });
    assert.equal(
      afterLastEligibleWorkDeletedRes.status,
      404,
      "deleting the last eligible active work must immediately stop serving circle banner media",
    );
    await account.prepare("UPDATE circles SET status = 'deleted' WHERE id = ?").bind(circleActive).run();
    const deletedCircle = await mf.dispatchFetch(`${base}/public/v1/works/${workEnJa}/banners.json?locale=ja`, { headers });
    assert.deepEqual(await deletedCircle.json(), { banners: [] });
    assert.ok(!deletedCircle.headers.get("Cache-Tag")?.includes(circleActive.replaceAll("-", "")));
  } finally {
    await mf.dispose();
  }
});

test("language fence intersects locales without advancing the delivered receipt", async () => {
  const mf = createEdge();
  try {
    const db = await mf.getD1Database("DB");
    await applyMigrationsFromDir(db, resolve(bannerRepo, "migrations"));
    const { fenceWorkLanguages } = loadCore("packages/banner-core/src/work-languages.ts");
    const frame = { workId: crypto.randomUUID(), circleId: crypto.randomUUID(), primaryLocale: "ja",
      locales: ["ja", "en"], payloadHash: "a".repeat(64) };
    const read = () => db.prepare("SELECT locales_json FROM work_language_settings WHERE work_id=?").bind(frame.workId).first("locales_json");
    await fenceWorkLanguages({ db }, frame, null);
    assert.equal(await read(), '["ja","en"]');
    const restore = await fenceWorkLanguages({ db }, { ...frame, locales: ["ja", "fr"] }, frame);
    assert.equal(await read(), '["ja"]');
    await restore();
    assert.equal(await read(), '["ja","en"]');
    assert.equal(await db.prepare("SELECT COUNT(*) n FROM work_language_receipts").first("n"), 0);
  } finally {
    await mf.dispose();
  }
});

test("banner destinations reject local hosts and allow public addresses", () => {
  checkDestinations(loadCore("packages/banner-core/src/banner-shared.ts").normalizeDestinationUrl);
});

function bannerRoute(runtime, authorization) {
  const entry = resolve(bannerRepo, "../account/worker/routes/banner.ts");
  const result = buildSync({
    entryPoints: [entry], bundle: true, platform: "node", format: "cjs", write: false,
    external: ["../core/auth", "../core/banner-runtime", "../core/internal-sso", "../core/shared-account",
      "../internal/banner", "@sentry/cloudflare", "cloudflare:workers"],
  });
  const dependencies = {
    "../core/auth": {
      requireServiceAuth(c, next) { c.set("user", authorization.account); return next(); },
      sessionIdentity: () => ({ userId: authorization.account.id }),
    },
    "../core/banner-runtime": { createAccountBannerRuntime: () => runtime },
    "../core/internal-sso": { authorizeBannerSession: () => authorization },
    "../core/shared-account": {},
    "../internal/banner": {},
    "@sentry/cloudflare": {},
  };
  const require = createRequire(entry);
  const module = {};
  new Function("module", "require", result.outputFiles[0].text)(module, id => dependencies[id] ?? require(id));
  const route = module.exports.default;
  route.onError((error, c) => {
    if (!error.status) throw error;
    return c.json({ code: error.code }, error.status);
  });
  return route;
}

test("multipart upload stores and returns only the safe basename", async () => {
  const mf = createEdge();
  try {
    const db = await mf.getD1Database("DB");
    await applyMigrationsFromDir(db, resolve(bannerRepo, "migrations"));
    const runtime = {
      db, media: await mf.getR2Bucket("MEDIA"), publicOrigin: "https://example.com", previewPathPrefix: "",
      maxMediaBytes: 10000, maxCircleMediaBytes: 100000, maxGlobalMediaBytes: 1000000,
      limitOperation() {}, flushPublicCachePurges() {},
    };
    const work = { id: crypto.randomUUID(), name: "work", languageSettings: { primaryLocale: "ja", locales: ["ja"] } };
    const route = bannerRoute(runtime, {
      account: { id: "user" },
      circles: [{ id: crypto.randomUUID(), name: "circle", works: [work], permissions: ["banner.create", "banner.view"] }],
    });
    function upload(filename) {
      const form = new FormData();
      form.set("workId", work.id);
      form.set("priority", "1");
      form.set("variants", JSON.stringify([{ locale: "ja", useDefaultContent: false, destinationUrl: "https://example.com/path" }]));
      const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      form.set("media:ja", new Blob([png], { type: "image/png" }), filename);
      return route.request("/banners", { method: "POST", body: form });
    }
    for (const [raw, expected] of [["../../qa.png", "qa.png"], ["C:\\dir\\banner.webp", "banner.webp"], ["a\u007fb.png", "ab.png"]]) {
      const response = await upload(raw);
      const body = await response.json();
      assert.equal(response.status, 201, JSON.stringify(body));
      assert.equal(body.data.variants[0].fileName, expected);
      assert.equal(await db.prepare("SELECT file_name FROM banner_variants WHERE banner_id = ?").bind(body.data.id).first("file_name"), expected);
    }
    for (const raw of ["../../", ".", "a..b.png", "a".repeat(256)]) {
      const response = await upload(raw);
      assert.equal(response.status, 422, raw);
      assert.equal((await response.json()).code, "INVALID_FILE_NAME");
    }
    assert.equal(await db.prepare("SELECT count(*) FROM banner_variants").first("count(*)"), 3);
  } finally {
    await mf.dispose();
  }
});
