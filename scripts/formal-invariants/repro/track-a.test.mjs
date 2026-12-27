import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { checkModel } from "../engine.mjs";
import lifecycle from "../models/account-lifecycle.mjs";
import languages from "../models/work-languages.mjs";
import access from "../models/auth-and-rbac.mjs";
import tokens from "../models/auth-tokens.mjs";
import integrations from "../models/oauth-integrations.mjs";

// Source projections. Execute the actual TS blocks on migrated SQLite.
// Only the modeled DB effects are in scope, not RPC transport, caches or media I/O.
const root = new URL("../../../", import.meta.url);
const core = "apps/account/worker/core/";
const notifications = core + "service-deletion-notifications.ts";
const sync = core + "work-language-sync.ts";
const banner = "packages/banner-core/src/";
const circleId = "00000000-0000-4000-8000-000000000001";
const workId = "00000000-0000-4000-8000-000000000002";
const start = 1700000000000;
function lines(file, first, last) {
  const src = readFileSync(new URL(file, root), "utf8").split(/\r?\n/);
  assert.ok(first > 0 && last <= src.length, file);
  return src.slice(first - 1, last).join("\n").replace(/^export /gm, "");
}
function block(code, args) {
  const body = stripTypeScriptTypes("async function replay() {\n" + code + "\n}");
  return Function(...Object.keys(args), body + "\nreturn replay();")(...Object.values(args));
}
function database(app, t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const dir = new URL("apps/" + app + "/migrations/", root);
  for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort())
    db.exec(readFileSync(new URL(file, dir), "utf8"));
  db.exec("PRAGMA foreign_keys=ON");
  function prepare(sql) {
    const statement = db.prepare(sql);
    function bind(...args) {
      const run = () => statement.columns().length
        ? { results: statement.all(...args) }
        : { meta: statement.run(...args), results: [] };
      return { run, all: run, first: () => run().results[0] ?? null };
    }
    return { bind, ...bind() };
  }
  function batch(statements) {
    db.exec("BEGIN");
    try {
      const rows = statements.map(stmt => stmt.run());
      db.exec("COMMIT");
      return rows;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return { db, prepare, batch };
}
function fixture(t) {
  const DB = database("account", t);
  DB.db.prepare("INSERT INTO circles(id,name,created_at,updated_at) VALUES (?,'demo',1,1)").run(circleId);
  return { DB, media: database("banner", t) };
}
async function create(media, work, id) {
  const row = { id, scope: work ? "work" : "circle", circle_id: circleId, work_id: work,
    name: "demo", paused: 0, priority: 1, starts_at: null, ends_at: null,
    created_by_user_id: "creator", created_at: start, updated_at: start, excluded_work_ids_json: "[]" };
  const file = banner + "banner-mutations.ts";
  const change = await block(lines(file, 375, 384) + "\nreturn change;", { row, runtime: { db: media } });
  const statements = [change];
  for (const locale of work ? ["ja", "en"] : ["ja"]) {
    const variant = { banner_id: id, locale, use_default_content: 0, destination_url: "https://example.org/",
      media_key: id + locale, media_type: "image", content_type: "image/png", file_name: "demo.png",
      byte_size: 1, created_at: start, updated_at: start };
    await block(lines(banner + "banner-shared.ts", 129, 130) + "\n" + lines(file, 288, 294), { runtime: { db: media }, statements, variant });
  }
  await block(lines(file, 296, 302), {
    runtime: { db: media }, statements, row, variants: [{ locale: "ja" }, { locale: "en" }],
  });
  media.batch(statements);
}

const deletion = core + "deletion.ts";
const purgeSource = () => [
  lines(deletion, 6, 7), lines(deletion, 16, 19), lines(notifications, 16, 19),
  lines(notifications, 39, 55), lines(deletion, 25, 75),
].join("\n");

test("I1: restore and re-request supersede legacy notifications only at purge", async t => {
  const { DB, media } = fixture(t);
  await create(media, null, "first");
  const args = { env: { DB }, circleId };
  const request = current => block(lines(core + "circle-management.ts", 42, 46), { ...args, current });
  const claim = current => block([lines(notifications, 21, 21), lines(notifications, 25, 25),
    lines(notifications, 134, 149), "return claimed.results;"].join("\n"), { ...args, current, filter: null });
  await request(start);
  assert.equal(DB.db.prepare("SELECT count(*) n FROM service_deletion_notifications").get().n, 0);
  DB.db.prepare(`INSERT INTO service_deletion_notifications
    (service,type,subject_id,circle_id,occurred_at,next_attempt_at,attempts,delivered_at)
    VALUES ('banner','circle.deleted',?,?,1,1,3,1), ('clip','circle.deleted',?,?,1,1,1,NULL)`)
    .run(circleId, circleId, circleId, circleId);
  assert.deepEqual(await claim(start), []);
  await block(lines("apps/account/worker/routes/circles.ts", 139, 143), { c: { env: args.env }, now: () => start + 1, circleId });
  await request(start + 2);
  const current = start + 2 + 30 * 86400000;
  const purge = at => block(purgeSource() + "\nreturn purgeCircle(env, item, now() - RETENTION_MS);",
    { ...args, item: { id: circleId, deletion_requested_at: at }, now: () => current });
  assert.equal(await purge(start), 0);
  assert.deepEqual(await claim(current), []);
  assert.equal(media.db.prepare("SELECT count(*) n FROM banners").get().n, 1);
  assert.equal(await purge(start + 2), 1);
  const rows = await claim(current);
  assert.equal(rows.length, 4);
  assert.ok(rows.every(row => row.occurred_at === current && row.attempts === 0));
  const row = rows.find(row => row.service === "banner");
  await block(lines(banner + "account-deletions.ts", 52, 94), {
    runtime: { db: media }, input: { type: row.type, circleId: row.circle_id },
    circleBannerCacheTag: String, circleMediaCacheTag: String,
    queuePurge: db => db.prepare("SELECT 1").bind(),
  });
  assert.equal(media.db.prepare("SELECT count(*) n FROM banners").get().n, 0);
});

function languageModules() {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `export { setWorkLanguageSettings } from "./${sync}";
        export { createAccountBannerRuntime } from "./${core}banner-runtime.ts";
        export { applyWorkLanguageChange, fenceWorkLanguages } from "./${banner}work-languages.ts";`,
      resolveDir: fileURLToPath(root),
    },
    external: ["cloudflare:workers"], platform: "node", format: "cjs", bundle: true, write: false,
  });
  const mod = {};
  const require = createRequire(import.meta.url);
  new Function("module", "require", outputFiles[0].text)(mod, id =>
    id === "cloudflare:workers" ? { waitUntil() {} } : require(id));
  return mod.exports;
}
const { setWorkLanguageSettings, createAccountBannerRuntime, applyWorkLanguageChange, fenceWorkLanguages } = languageModules();
const bilingual = { workId, circleId, primaryLocale: "ja", locales: ["ja", "en"] };
const japanese = { ...bilingual, locales: ["ja"] };
const authorized = { async authorize() {} };

async function languageFixture(t) {
  const { DB, media } = fixture(t);
  DB.db.prepare("INSERT INTO works(id,circle_id,name,created_at,updated_at) VALUES (?,?,'demo',1,1)").run(workId, circleId);
  const env = {
    DB, BANNER_DB: media, LOGSET_DB: database("logset", t),
    BANNER_PUBLIC_ORIGIN: "https://banner.example", LOGSET_PUBLIC_ORIGIN: "https://logset.example",
    BANNER_PUBLIC: { async flushPublicCachePurges() {
      media.db.exec("DELETE FROM cache_purges");
      return { outcome: "idle" };
    } },
  };
  const read = () => media.db.prepare("SELECT primary_locale, locales_json, updated_at FROM work_language_settings").get();
  const { synchronization } = await setWorkLanguageSettings(env, bilingual, authorized);
  assert.equal(synchronization.status, "complete");
  return { env, media, read, synchronization };
}

test("I2.locale: rejected authorization never writes a fence", async t => {
  const { env, media } = await languageFixture(t);
  const changes = () => media.db.prepare("SELECT total_changes() AS n").get().n;
  const before = changes();
  await assert.rejects(setWorkLanguageSettings(env, japanese, {
    async authorize() { throw new Error("denied"); },
  }), /denied/);
  assert.equal(changes(), before);
});

test("I2.locale: a concurrent same-head save leaves the failed shrink reversible", async t => {
  const { env, read, synchronization } = await languageFixture(t);
  let fenced, saved, afterSave;
  const failing = { ...env, DB: { ...env.DB, async batch() {
    fenced = read();
    saved = await setWorkLanguageSettings(env, bilingual, authorized);
    afterSave = read();
    throw new Error("commit failed");
  } } };
  await assert.rejects(setWorkLanguageSettings(failing, japanese, authorized), { code: "WORK_LANGUAGE_STORAGE_UNAVAILABLE" });
  assert.equal(fenced.locales_json, '["ja"]');
  assert.deepEqual(saved.synchronization, synchronization);
  assert.equal(read().locales_json, '["ja","en"]');
  assert.deepEqual(afterSave, fenced);
});

test("I2.locale: replaying the current receipt immediately restores a missing Banner row", async t => {
  const { env, media, read, synchronization } = await languageFixture(t);
  const { protocol, revision, operationId, payloadHash } = synchronization;
  media.db.exec("DELETE FROM work_language_settings");
  await applyWorkLanguageChange(createAccountBannerRuntime(env), { ...bilingual, protocol, revision, operationId, payloadHash });
  assert.equal(read()?.locales_json, '["ja","en"]');
});

test("I2.locale: same-head save repairs an abandoned fence only after 15 seconds", async t => {
  const { env, media, read, synchronization } = await languageFixture(t);
  const initial = read();
  await fenceWorkLanguages({ db: media }, { ...japanese, payloadHash: "a".repeat(64) }, bilingual);
  const fenced = read();
  assert.equal(fenced.locales_json, '["ja"]');
  let now = fenced.updated_at + 14_999;
  t.mock.method(Date, "now", () => now);
  const save = async () => assert.deepEqual((await setWorkLanguageSettings(env, bilingual, authorized)).synchronization, synchronization);
  await save();
  assert.deepEqual(read(), fenced);
  now++;
  await save();
  const repaired = read();
  assert.equal(repaired.locales_json, initial.locales_json);
  await save();
  assert.deepEqual(read(), repaired);
});

test("I2.locale: restoring an unconfigured Account keeps legacy Banner settings", async t => {
  const { media } = fixture(t);
  const runtime = { db: media };
  const payloadHash = "a".repeat(64);
  await fenceWorkLanguages(runtime, { ...bilingual, primaryLocale: "en", payloadHash }, null);
  const restore = await fenceWorkLanguages(runtime, { ...japanese, payloadHash }, null);
  await restore();
  const row = media.db.prepare("SELECT primary_locale, locales_json FROM work_language_settings").get();
  assert.equal(row?.primary_locale, "en");
  assert.equal(row.locales_json, '["ja","en"]');
});

test("I2.locale: both commit orders protect a prepared English banner", async t => {
  const { DB, media } = fixture(t);
  DB.db.prepare(`INSERT INTO works(id,circle_id,name,created_at,updated_at)
    VALUES (?,?,'demo',1,1)`).run(workId, circleId);
  const budget = { check() {} };
  async function settings(locales) {
    const frame = { protocol: 2, circleId, workId, primaryLocale: "ja", locales };
    frame.payloadHash = await block(lines(sync, 76, 81) + "\nreturn workLanguageHash(frame);", { frame });
    return frame;
  }
  // Run commitSettings up to the transaction boundary, before snapshot decoding.
  function commit(frame) {
    return block([lines(sync, 170, 176), lines(sync, 259, 260), lines(sync, 263, 306),
      "catch (error) { throw error; }"].join("\n"), { frame, env: { DB }, budget, now: () => start, audit: {} });
  }
  await commit(await settings(["ja", "en"]));
  const frame = await settings(["ja"]);
  const fence = () => fenceWorkLanguages({ db: media }, frame, bilingual);
  const restore = await fence();
  await assert.rejects(create(media, workId, "during"), /BANNER_CONFLICT/);
  await restore();
  await create(media, workId, "first");
  await assert.rejects(fence(), { code: "BANNER_CONFLICT" });
  assert.equal(media.db.prepare("SELECT locales_json FROM work_language_settings").get().locales_json, '["ja","en"]');
  media.db.exec("DELETE FROM banner_variants; DELETE FROM banners");
  await fence();
  await commit(frame);
  await assert.rejects(create(media, workId, "after"), /BANNER_CONFLICT/);
  assert.equal(media.db.prepare("SELECT count(*) n FROM banners").get().n, 0);
  assert.equal(DB.db.prepare("SELECT enabled_locales_json FROM works").get().enabled_locales_json, '["ja"]');
});

test("Circle and User purge: one millisecond before and at 30 days", async t => {
  const { DB } = fixture(t);
  DB.db.exec(`INSERT INTO users(id,email,email_verified_at,display_name,webauthn_user_id,created_at,updated_at)
    VALUES ('user','demo@example.org',1,'demo','demo',1,1)`);
  DB.db.prepare("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES (?,'user','owner',1)").run(circleId);
  await block(lines("apps/account/worker/routes/account.ts", 911, 932),
    { c: { env: { DB } }, current: start, user: { id: "user" } });
  assert.equal(DB.db.prepare("SELECT count(*) n FROM service_deletion_notifications").get().n, 0);
  for (const [subject, id] of [["Circle", circleId], ["User", "user"]]) {
    for (const offset of [-1, 0]) {
      const now = () => start + 30 * 86400000 + offset;
      const result = await block([purgeSource(),
        "return purge" + subject + "(env, item, now() - RETENTION_MS);"].join("\n"),
        { env: { DB }, item: { id, deletion_requested_at: start }, now });
      assert.equal(result, offset === 0 ? 1 : 0, subject);
    }
  }
});

for (const spec of [lifecycle, languages, access, tokens, integrations]) {
  const report = checkModel(spec);
  test(spec.id, () => {
    for (const ref of spec.codeRefs) {
      const [file, range] = ref.split(":");
      assert.ok(lines(file, ...range.split("-").map(Number)).trim());
    }
    assert.deepEqual(report, checkModel(spec));
    assert.equal(report.truncated, false);
    assert.match(report.mermaid, /^stateDiagram-v2/);
    for (const check of report.mutantChecks) assert.ok(check.caught, check.name);
    for (const inv of report.invariants) {
      assert.equal(inv.status, "PROVED");
      assert.ok(report.mutantChecks.some(m => m.targetInvariantId === inv.id), inv.id);
    }
    console.log(spec.id, report.exploredStates, report.exploredTransitions, report.mutantChecks.length,
      report.invariants.map(i => i.id + "=" + i.status).join(" "));
  });
}

test("BFS: canonical keys, branching, shortest trace and incomplete exploration", () => {
  const spec = {
    initialStates: () => [{ x: 0, y: 0 }, { y: 0, x: 0 }],
    actions: [{ name: "branch", label: "branch", enabled: s => s.x < 2,
      step: s => [{ ...s, x: s.x + 1 }, { ...s, x: 2 }] }],
    invariants: [{ id: "limit", check: s => s.x < 2 }],
  };
  const report = checkModel(spec);
  assert.equal(report.exploredStates, 3);
  assert.equal(report.exploredTransitions, 4);
  assert.equal(report.invariants[0].trace.length, 2);
  assert.match(report.mermaid, /violation limit/);
  for (const bounds of [{ maxDepth: 0 }, { maxStates: 2 }])
    assert.equal(checkModel({ ...spec, bounds }).invariants[0].status, "BOUND_REACHED");
});
