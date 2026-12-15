import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");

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

function buildFakeAccountWorkerScript() {
  return `
    import { WorkerEntrypoint } from "cloudflare:workers";
    export class LogsetInternalApi extends WorkerEntrypoint {
      async fetch() {
        return Response.json({ error: { code: "NOT_FOUND", message: "not found" } }, { status: 404 });
      }
    }
    export default {
      async fetch() {
        return new Response("fake account");
      }
    };
  `;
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

async function applyMigrations(db) {
  const migrationsDir = resolve(repo, "migrations");
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sqlText = await readFile(resolve(migrationsDir, file), "utf8");
    for (const stmt of splitSqlStatements(sqlText)) {
      await db.prepare(stmt).run();
    }
  }
}

test("Public changelog excludes hidden update types and does not leak future publish times in browser Cache-Control", async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    workers: [
      {
        name: "releasekit-logset",
        modulesRoot: resolve(repo, "dist/logset_arito"),
        modules: collectEsModules(resolve(repo, "dist/logset_arito"), resolve(repo, "dist/logset_arito/index.js")),
        compatibilityDate: "2026-08-08",
        compatibilityFlags: ["nodejs_compat"],
        assets: {
          directory: resolve(repo, "dist/client"),
          binding: "ASSETS",
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: "single-page-application" },
        },
        d1Databases: { DB: "logset-sec-db" },
        ratelimits: {
          SSO_IP_LIMITER: { namespace_id: "3001", simple: { limit: 1000, period: 60 } },
          SSO_TOTAL_LIMITER: { namespace_id: "3002", simple: { limit: 1000, period: 60 } },
          PUBLIC_IP_LIMITER: { namespace_id: "3003", simple: { limit: 1000, period: 60 } },
          OPERATION_LIMITER: { namespace_id: "3004", simple: { limit: 1000, period: 60 } },
        },
        serviceBindings: {
          ACCOUNT: { name: "fake-account", entrypoint: "LogsetInternalApi" },
        },
        bindings: {
          APP_ORIGIN: "https://logset.releasekit.example.com",
          ACCOUNT_ORIGIN: "https://account.releasekit.example.com",
          SSO_CLIENT_ID: "logset",
          SESSION_TTL_DAYS: "30",
        },
      },
      {
        name: "fake-account",
        modules: true,
        script: buildFakeAccountWorkerScript(),
        compatibilityDate: "2026-08-08",
      },
    ],
  }));

  try {
    const mfUrl = await mf.ready;
    const base = `http://localhost:${mfUrl.port}`;
    const db = await mf.getD1Database("DB");
    await applyMigrations(db);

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
    const jsonRes1 = await fetch(`${base}/o/${publicId}.json`, { headers });
    assert.equal(jsonRes1.status, 200);
    assert.equal(jsonRes1.headers.get("Cache-Control"), "public, max-age=900, stale-while-revalidate=3600");
    assert.equal(jsonRes1.headers.get("Cloudflare-CDN-Cache-Control"), "public, max-age=86400");
    const jsonBody = await jsonRes1.json();
    assert.deepEqual(jsonBody.updateTypes, ["Feature"]);
    assert.equal(jsonBody.entries.length, 1);
    assert.equal(jsonBody.entries[0].version, "1.0.0");

    const htmlRes1 = await fetch(`${base}/p/${publicId}`, { headers });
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

    const jsonRes2 = await fetch(`${base}/o/${publicId}.json`, { headers });
    assert.equal(jsonRes2.status, 200);
    assert.equal(jsonRes2.headers.get("Cache-Control"), "public, max-age=900, stale-while-revalidate=3600");
    const jsonEdgeCdn = jsonRes2.headers.get("Cloudflare-CDN-Cache-Control") ?? "";
    const jsonEdgeMatch = /^public, max-age=(\d+)$/u.exec(jsonEdgeCdn);
    assert.ok(jsonEdgeMatch, `Expected edge max-age header, got ${jsonEdgeCdn}`);
    const jsonEdgeSeconds = Number(jsonEdgeMatch[1]);
    assert.ok(jsonEdgeSeconds >= 1 && jsonEdgeSeconds <= 75, `Unexpected edge max-age ${jsonEdgeSeconds}`);

    const htmlRes2 = await fetch(`${base}/p/${publicId}`, { headers });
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

test("Account Hub workScoped compatibility, cross-tenant oracle protection, and theme-bootstrap palette parity", async () => {
  const themeBootstrap = await readFile(resolve(repo, "public/theme-bootstrap.js"), "utf8");
  assert.ok(themeBootstrap.includes('dark: "#1b1b1b"'));
  assert.ok(themeBootstrap.includes('light: "#f1f1f1"'));
  assert.equal(themeBootstrap.includes("#121212"), false);
  assert.equal(themeBootstrap.includes("#f0f0f0"), false);

  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    workers: [
      {
        name: "releasekit-logset",
        modulesRoot: resolve(repo, "dist/logset_arito"),
        modules: collectEsModules(resolve(repo, "dist/logset_arito"), resolve(repo, "dist/logset_arito/index.js")),
        compatibilityDate: "2026-08-08",
        compatibilityFlags: ["nodejs_compat"],
        assets: {
          directory: resolve(repo, "dist/client"),
          binding: "ASSETS",
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: "single-page-application" },
        },
        d1Databases: { DB: "logset-oracle-db" },
        ratelimits: {
          SSO_IP_LIMITER: { namespace_id: "3011", simple: { limit: 1000, period: 60 } },
          SSO_TOTAL_LIMITER: { namespace_id: "3012", simple: { limit: 1000, period: 60 } },
          PUBLIC_IP_LIMITER: { namespace_id: "3013", simple: { limit: 1000, period: 60 } },
          OPERATION_LIMITER: { namespace_id: "3014", simple: { limit: 1000, period: 60 } },
        },
        serviceBindings: {
          ACCOUNT: { name: "fake-account", entrypoint: "LogsetInternalApi" },
        },
        bindings: {
          APP_ORIGIN: "https://logset.releasekit.example.com",
          ACCOUNT_ORIGIN: "https://account.releasekit.example.com",
          SSO_CLIENT_ID: "logset",
          SESSION_TTL_DAYS: "30",
        },
      },
      {
        name: "fake-account",
        modules: true,
        script: buildFakeAccountWorkerScript(),
        compatibilityDate: "2026-08-08",
      },
      {
        name: "hub-caller",
        modules: true,
        script: `
          export default {
            async fetch(request, env) {
              return env.LOGSET_HUB.fetch(request);
            }
          };
        `,
        compatibilityDate: "2026-08-08",
        serviceBindings: {
          LOGSET_HUB: { name: "releasekit-logset", entrypoint: "AccountHubInternalApi" },
        },
      },
    ],
  }));

  try {
    await mf.ready;
    const db = await mf.getD1Database("DB");
    await applyMigrations(db);
    const hubCaller = await mf.getWorker("hub-caller");

    const circleA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const circleB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const workA = "11111111-1111-4111-8111-111111111111";
    const workB = "22222222-2222-4222-8222-222222222222";
    const missingWork = "33333333-3333-4333-8333-333333333333";
    const outputA = "44444444-4444-4444-8444-444444444444";
    const missingOutput = "55555555-5555-4555-8555-555555555555";
    const entryA = "66666666-6666-4666-8666-666666666666";
    const missingEntry = "77777777-7777-4777-8777-777777777777";
    const userA = "88888888-8888-4888-8888-888888888888";
    const userB = "99999999-9999-4999-8999-999999999999";

    const nowMs = Date.now();
    await db.prepare(
      `INSERT INTO work_language_receipts (
        work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash, write_active, applied_at
      ) VALUES (?, ?, 0, NULL, 'ja', '["ja"]', ?, 1, ?)`,
    ).bind(workA, circleA, "0".repeat(64), nowMs).run();
    await db.prepare(
      `INSERT INTO changelog_outputs (
        id, public_id, circle_id, circle_name, work_id, work_name, name,
        primary_locale, enabled_locales_json, update_types_json, hidden_public_update_types_json,
        optional_fields_json, publication_revision, created_by_user_id, created_at, updated_at
      ) VALUES (?, 'OraclePubId00001', ?, 'Circle A', ?, 'Work A', 'Work A 更新履歴',
        'ja', '["ja"]', '["Feature"]', '[]', '["title"]', 1, ?, ?, ?)`,
    ).bind(outputA, circleA, workA, userA, nowMs, nowMs).run();
    await db.prepare(
      `INSERT INTO changelog_entries (
        id, output_id, version, update_type, platforms_json, release_channel, status,
        published_at, created_by_user_id, updated_by_user_id, created_at, updated_at
      ) VALUES (?, ?, '1.0.0', 'Feature', '[]', NULL, 'published', ?, ?, ?, ?, ?)`,
    ).bind(entryA, outputA, nowMs - 10_000, userA, userA, nowMs, nowMs).run();
    await db.prepare(
      `INSERT INTO changelog_entry_localizations (entry_id, locale, title, content)
       VALUES (?, 'ja', '初版', '公開しました')`,
    ).bind(entryA).run();

    const makeAuth = (userId, circleId, workId, permissions, extraCircle = {}) => ({
      account: {
        id: userId,
        email: "user@example.com",
        displayName: "Tester",
        avatarUrl: null,
        theme: "system",
        developerMode: false,
      },
      circles: [
        {
          id: circleId,
          name: "Circle",
          role: "integration",
          permissions,
          ...extraCircle,
          works: [
            {
              id: workId,
              name: "Work",
              languageSettings: { primaryLocale: "ja", locales: ["ja"] },
            },
          ],
        },
      ],
    });

    async function callTool(authorization, name, input) {
      const res = await hubCaller.fetch("https://logset.internal/tools/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authorization, name, input }),
      });
      return { status: res.status, body: await res.json() };
    }

    const authB = makeAuth(userB, circleB, workB, ["logset.view", "logset.create", "logset.update", "logset.delete"], { workScoped: true });
    const sampleSettings = { updateTypes: ["Feature"], optionalFields: ["title"] };
    const sampleEntry = {
      version: "1.0.1",
      localizations: [{ locale: "ja", title: "更新", content: "修正内容" }],
      updateType: "Feature",
      status: "published",
      publishedAt: nowMs,
    };

    // 1. saveOutputSettings: cross-tenant existing workId vs nonexistent workId must be identical 403 without permission leak
    const saveExistingCross = await callTool(authB, "configure_changelog_output", { workId: workA, ...sampleSettings });
    const saveMissingCross = await callTool(authB, "configure_changelog_output", { workId: missingWork, ...sampleSettings });
    assert.equal(saveExistingCross.status, 403);
    assert.deepEqual(saveExistingCross, saveMissingCross);
    assert.equal(saveExistingCross.body?.error?.details, undefined);

    // 2. getOutput / deleteOutput / createEntry: cross-tenant existing outputId vs nonexistent outputId must be identical 404
    for (const [toolName, extraInput] of [
      ["list_changelog_entries", { offset: 0 }],
      ["delete_changelog_output", {}],
      ["create_changelog_entry", sampleEntry],
    ]) {
      const resExisting = await callTool(authB, toolName, { outputId: outputA, ...extraInput });
      const resMissing = await callTool(authB, toolName, { outputId: missingOutput, ...extraInput });
      assert.equal(resExisting.status, 404, `${toolName} cross-tenant must return 404`);
      assert.deepEqual(resExisting, resMissing, `${toolName} must not leak output existence`);
    }

    // 3. updateEntry / deleteEntry: cross-tenant existing entryId vs nonexistent entryId must be identical 404
    for (const [toolName, extraInput] of [
      ["update_changelog_entry", sampleEntry],
      ["delete_changelog_entry", {}],
    ]) {
      const resExisting = await callTool(authB, toolName, { entryId: entryA, ...extraInput });
      const resMissing = await callTool(authB, toolName, { entryId: missingEntry, ...extraInput });
      assert.equal(resExisting.status, 404, `${toolName} cross-tenant must return 404`);
      assert.deepEqual(resExisting, resMissing, `${toolName} must not leak entry existence`);
    }

    // 4. Same-tenant viewer retains 200 on read and 403 PERMISSION_DENIED on write
    const viewerA = makeAuth(userA, circleA, workA, ["logset.view"], { workScoped: true });
    const viewRes = await callTool(viewerA, "list_changelog_entries", { outputId: outputA, offset: 0 });
    assert.equal(viewRes.status, 200);
    const viewerCreate = await callTool(viewerA, "create_changelog_entry", { outputId: outputA, ...sampleEntry });
    assert.equal(viewerCreate.status, 403);
    assert.equal(viewerCreate.body?.error?.details?.permission, "logset.create");

    // 5. Authorized owner with workScoped: true succeeds across all endpoints
    const ownerA = makeAuth(userA, circleA, workA, ["logset.view", "logset.create", "logset.update", "logset.delete"], { workScoped: true });
    const cfgRes = await callTool(ownerA, "configure_changelog_output", { workId: workA, updateTypes: ["Feature", "Bugfix"], optionalFields: ["title"] });
    assert.equal(cfgRes.status, 200);
    const createRes = await callTool(ownerA, "create_changelog_entry", { outputId: outputA, ...sampleEntry });
    assert.equal(createRes.status, 200);
    const createdEntryId = createRes.body.data.id;
    const updRes = await callTool(ownerA, "update_changelog_entry", { entryId: createdEntryId, ...sampleEntry, version: "1.0.2" });
    assert.equal(updRes.status, 200);
    const delEntryRes = await callTool(ownerA, "delete_changelog_entry", { entryId: createdEntryId });
    assert.equal(delEntryRes.status, 200);
    const delOutRes = await callTool(ownerA, "delete_changelog_output", { outputId: outputA });
    assert.equal(delOutRes.status, 200);
  } finally {
    await mf.dispose();
  }
});

const bannerRepo = resolve(repo, "../banner");

async function applyMigrationsFromDir(db, migrationsDir) {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sqlText = await readFile(resolve(migrationsDir, file), "utf8");
    for (const stmt of splitSqlStatements(sqlText)) {
      await db.prepare(stmt).run();
    }
  }
}

test("BannerWorker /public/v2/media enforces circle active works, excluded_work_ids_json, work locales, circle media purge tags, and unified logset cache purges", async () => {
  const circleActive = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
  const circleEmpty = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
  const workEnJa = "11111111-aaaa-4aaa-8aaa-111111111111";
  const workJaOnly = "22222222-bbbb-4bbb-8bbb-222222222222";
  const bannerAllExcluded = "33333333-cccc-4ccc-8ccc-333333333333";
  const bannerEnExcluded = "44444444-dddd-4ddd-8ddd-444444444444";
  const bannerEmptyCircle = "55555555-eeee-4eee-8eee-555555555555";
  const bannerPostDeleteUncached = "77777777-aaaa-4aaa-8aaa-777777777777";
  const opId = "66666666-ffff-4fff-8fff-666666666666";
  const applyPayloadBytes = new TextEncoder().encode(
    JSON.stringify({ circleId: circleActive, workId: workEnJa, primaryLocale: "ja", locales: ["ja"] }),
  );
  const applyPayloadHash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", applyPayloadBytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");

  const fakeBannerAccountScript = `
    import { WorkerEntrypoint } from "cloudflare:workers";
    let deletedWorkJaOnly = false;
    function getCircles() {
      return {
        "${circleActive}": {
          id: "${circleActive}",
          works: [
            { id: "${workEnJa}", languageSettings: { primaryLocale: "ja", locales: ["ja", "en"] } },
            ...(deletedWorkJaOnly ? [] : [{ id: "${workJaOnly}", languageSettings: { primaryLocale: "ja", locales: ["ja"] } }])
          ]
        },
        "${circleEmpty}": {
          id: "${circleEmpty}",
          works: []
        }
      };
    }
    export class BannerInternalApi extends WorkerEntrypoint {
      async fetch(request) {
        const url = new URL(request.url);
        const body = await request.json();
        if (url.pathname === "/test/delete-work-ja-only") {
          deletedWorkJaOnly = true;
          return Response.json({ ok: true });
        }
        if (url.pathname === "/circles/resolve") {
          return Response.json({ data: getCircles()[body.circleId] ?? null });
        }
        if (url.pathname === "/works/resolve") {
          if (body.workId === "${workEnJa}") {
            return Response.json({ data: { id: "${workEnJa}", circleId: "${circleActive}", languageSettings: { primaryLocale: "ja", locales: ["ja", "en"] } } });
          }
          if (body.workId === "${workJaOnly}") {
            return Response.json({ data: { id: "${workJaOnly}", circleId: "${circleActive}", languageSettings: { primaryLocale: "ja", locales: ["ja"] } } });
          }
          return Response.json({ data: null });
        }
        if (url.pathname === "/work-languages/v2/current") {
          return Response.json({
            data: {
              protocol: 2,
              circleId: body.circleId,
              workId: body.workId,
              configured: true,
              revision: 2,
              operationId: "${opId}",
              primaryLocale: "ja",
              locales: ["ja"],
              payloadHash: "${applyPayloadHash}"
            }
          });
        }
        return Response.json({ error: { code: "NOT_FOUND", message: "not found" } }, { status: 404 });
      }
    }
    export default {
      async fetch(request) {
        if (new URL(request.url).pathname === "/test/delete-work-ja-only") {
          deletedWorkJaOnly = true;
        }
        return Response.json({ ok: true });
      }
    };
  `;

  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    workers: [
      {
        name: "releasekit-banner",
        modulesRoot: resolve(bannerRepo, "dist/banner_arito"),
        modules: collectEsModules(resolve(bannerRepo, "dist/banner_arito"), resolve(bannerRepo, "dist/banner_arito/index.js")),
        compatibilityDate: "2026-08-08",
        compatibilityFlags: ["nodejs_compat"],
        assets: {
          directory: resolve(bannerRepo, "dist/client"),
          binding: "ASSETS",
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: "single-page-application" },
        },
        d1Databases: {
          DB: "banner-pr3-sec-db",
          LOGSET_DB: "logset-pr3-sec-db",
        },
        r2Buckets: ["MEDIA"],
        ratelimits: {
          SSO_IP_LIMITER: { namespace_id: "4001", simple: { limit: 1000, period: 60 } },
          SSO_TOTAL_LIMITER: { namespace_id: "4002", simple: { limit: 1000, period: 60 } },
          OPERATION_LIMITER: { namespace_id: "4003", simple: { limit: 1000, period: 60 } },
          PUBLIC_IP_LIMITER: { namespace_id: "4004", simple: { limit: 1000, period: 60 } },
          LOGSET_PUBLIC_IP_LIMITER: { namespace_id: "4005", simple: { limit: 1000, period: 60 } },
        },
        serviceBindings: {
          ACCOUNT: { name: "fake-banner-account", entrypoint: "BannerInternalApi" },
        },
        bindings: {
          APP_ORIGIN: "https://banner.releasekit.example.com",
          LOGSET_PUBLIC_ORIGIN: "https://logset.releasekit.example.com",
          ACCOUNT_ORIGIN: "https://account.releasekit.example.com",
          REDIRECT_APP_TO_ACCOUNT: "true",
          SSO_CLIENT_ID: "banner",
          SESSION_TTL_DAYS: "30",
          MAX_MEDIA_BYTES: "5242880",
          MAX_CIRCLE_MEDIA_BYTES: "26214400",
          MAX_GLOBAL_MEDIA_BYTES: "1610612736",
        },
      },
      {
        name: "fake-banner-account",
        modules: true,
        script: fakeBannerAccountScript,
        compatibilityDate: "2026-08-08",
      },
      {
        name: "banner-hub-caller",
        modules: true,
        script: `
          export default {
            async fetch(request, env) {
              return env.BANNER_HUB.fetch(request);
            }
          };
        `,
        compatibilityDate: "2026-08-08",
        serviceBindings: {
          BANNER_HUB: { name: "releasekit-banner", entrypoint: "AccountHubInternalApi" },
        },
      },
    ],
  }));

  try {
    const mfUrl = await mf.ready;
    const base = `http://localhost:${mfUrl.port}`;
    const bannerDb = await mf.getD1Database("DB");
    const logsetDb = await mf.getD1Database("LOGSET_DB");
    const mediaBucket = await mf.getR2Bucket("MEDIA");
    const hubCaller = await mf.getWorker("banner-hub-caller");

    await applyMigrationsFromDir(bannerDb, resolve(bannerRepo, "migrations"));
    await applyMigrationsFromDir(logsetDb, resolve(repo, "migrations"));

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
    const allExcludedRes = await fetch(`${base}/public/v2/media/${bannerAllExcluded}/ja`, { headers });
    assert.equal(allExcludedRes.status, 404, "circle banner excluding all active works must return 404");

    const enExcludedEnRes = await fetch(`${base}/public/v2/media/${bannerEnExcluded}/en`, { headers });
    assert.equal(enExcludedEnRes.status, 404, "circle banner excluding the only work with en enabled must return 404 for en");

    const enExcludedJaRes = await fetch(`${base}/public/v2/media/${bannerEnExcluded}/ja`, { headers });
    assert.equal(enExcludedJaRes.status, 200, "circle banner with active non-excluded ja work must serve ja media");
    assert.ok((enExcludedJaRes.headers.get("Cache-Tag") ?? "").includes(`banner-media-circle-${circleActive.replaceAll("-", "")}`));

    const emptyCircleRes = await fetch(`${base}/public/v2/media/${bannerEmptyCircle}/ja`, { headers });
    assert.equal(emptyCircleRes.status, 404, "circle banner in circle with zero active works must return 404");

    await logsetDb.prepare("INSERT INTO cache_purges (tag, requested_at) VALUES ('logset-out-pending', ?)").bind(nowMs - 5_000).run();
    await bannerDb.prepare("UPDATE cache_purge_slot SET attempted_at = ? WHERE id = 1").bind(nowMs).run();

    const applyRes = await hubCaller.fetch("https://banner.internal/work-languages/v2/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        protocol: 2,
        circleId: circleActive,
        workId: workEnJa,
        revision: 2,
        operationId: opId,
        primaryLocale: "ja",
        locales: ["ja"],
        payloadHash: applyPayloadHash,
      }),
    });
    assert.equal(applyRes.status, 200);

    const expectedCircleMediaTag = `banner-media-circle-${circleActive.replaceAll("-", "")}`;
    const queuedBannerTags = await bannerDb.prepare("SELECT tag FROM cache_purges ORDER BY tag").all();
    assert.ok(
      queuedBannerTags.results.some((row) => row.tag === expectedCircleMediaTag),
      `applyWorkLanguageChange must queue ${expectedCircleMediaTag}, got ${JSON.stringify(queuedBannerTags.results)}`,
    );

    await bannerDb.prepare("DELETE FROM cache_purges").run();
    const fakeAccount = await mf.getWorker("fake-banner-account");
    await fakeAccount.fetch("https://account.internal/test/delete-work-ja-only", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const delRes = await hubCaller.fetch("https://banner.internal/account/deletions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "work.deleted",
        circleId: circleActive,
        workId: workJaOnly,
        occurredAt: nowMs + 1000,
      }),
    });
    assert.equal(delRes.status, 200);

    const queuedAfterDelete = await bannerDb.prepare("SELECT tag FROM cache_purges ORDER BY tag").all();
    assert.ok(
      queuedAfterDelete.results.some((row) => row.tag === expectedCircleMediaTag),
      `work.deleted must queue ${expectedCircleMediaTag}, got ${JSON.stringify(queuedAfterDelete.results)}`,
    );

    const afterLastEligibleWorkDeletedRes = await fetch(`${base}/public/v2/media/${bannerPostDeleteUncached}/ja`, { headers });
    assert.equal(
      afterLastEligibleWorkDeletedRes.status,
      404,
      "deleting the last eligible active work must immediately stop serving circle banner media",
    );
  } finally {
    await mf.dispose();
  }
});
