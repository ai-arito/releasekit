import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { checkModel } from "../engine.mjs";
import lifecycle from "../models/account-lifecycle.mjs";
import languages from "../models/work-languages.mjs";
import access from "../models/auth-and-rbac.mjs";
import tokens from "../models/auth-tokens.mjs";
import integrations from "../models/oauth-integrations.mjs";

// Source projections at 60e9f7c5. Execute the actual TS blocks on migrated SQLite.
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
      return { run, all: run };
    }
    return { bind };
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
  const file = banner + "banners.ts";
  const change = await block(lines(file, 1150, 1159) + "\nreturn change;", { row, runtime: { db: media } });
  const statements = [change];
  for (const locale of work ? ["ja", "en"] : ["ja"]) {
    const variant = { banner_id: id, locale, use_default_content: 0, destination_url: "https://example.org/",
      media_key: id + locale, media_type: "image", content_type: "image/png", file_name: "demo.png",
      byte_size: 1, created_at: start, updated_at: start };
    await block(lines(file, 162, 163) + "\n" + lines(file, 1070, 1076), { runtime: { db: media }, statements, variant });
  }
  media.batch(statements);
}

async function replayCircle(t, trace) {
  const { DB, media } = fixture(t);
  await create(media, null, "first");
  let row;
  for (const { action, state } of trace) {
    const current = start + state.epoch;
    const args = { env: { DB }, circleId, current, row };
    switch (action) {
      case "initial": break;
      case "request":
        await block([lines(notifications, 16, 19), lines(notifications, 39, 50),
          lines(core + "circle-management.ts", 43, 50)].join("\n"), args);
        break;
      case "claim": {
        const result = await block([lines(notifications, 21, 21), lines(notifications, 25, 25),
          lines(notifications, 143, 157), "return claimed.results;"].join("\n"),
          { ...args, filter: { subjectIds: [circleId] } });
        row = result.find(r => r.service === "banner");
        assert.equal(row.occurred_at, current);
        break;
      }
      case "deliver":
        await block(lines(banner + "account-deletions.ts", 52, 94), {
          runtime: { db: media }, input: { type: row.type, circleId: row.circle_id },
          circleBannerCacheTag: String, circleMediaCacheTag: String,
          queuePurge: db => db.prepare("SELECT 1").bind(),
        });
        break;
      case "ack":
        await block(lines(notifications, 167, 171), { ...args, attemptedAt: current, attempts: row.attempts + 1 });
        break;
      case "restore":
        await block(lines("apps/account/worker/routes/circles.ts", 141, 145), { c: { env: { DB } }, now: () => current, circleId });
        break;
      case "create": await create(media, null, "second"); break;
      default: assert.fail(action);
    }
    const circle = DB.db.prepare("SELECT * FROM circles WHERE id=?").get(circleId);
    const event = DB.db.prepare("SELECT * FROM service_deletion_notifications WHERE service='banner'").get();
    assert.equal(circle.status, state.pending ? "deletion_requested" : "active");
    assert.equal(circle.deletion_requested_at, state.pending ? current : null);
    assert.equal(event?.occurred_at ?? null, state.event ? start + state.event : null);
    assert.equal(event?.delivered_at != null, state.delivery === "done");
    assert.equal(media.db.prepare("SELECT count(*) n FROM banners").get().n, Number(state.banner));
  }
}

async function replayLanguages(t, trace) {
  const { DB, media } = fixture(t);
  DB.db.prepare(`INSERT INTO works(id,circle_id,name,created_at,updated_at)
    VALUES (?,?,'demo',1,1)`).run(workId, circleId);
  const budget = { check() {} };
  async function settings(locales) {
    const frame = { protocol: 2, circleId, workId, primaryLocale: "ja", locales };
    frame.payloadHash = await block(lines(sync, 75, 80) + "\nreturn workLanguageHash(frame);", { frame });
    return frame;
  }
  // Run commitSettings up to the transaction boundary, before snapshot decoding.
  function commit(frame) {
    return block([lines(sync, 169, 175), lines(sync, 258, 259), lines(sync, 262, 305),
      "catch (error) { throw error; }"].join("\n"), { frame, env: { DB }, budget, now: () => start, audit: {} });
  }
  await commit(await settings(["ja", "en"]));
  const frame = await settings(["ja"]);
  for (const { action, state } of trace) {
    switch (action) {
      case "initial": break;
      case "validate":
        await block(lines(banner + "work-languages.ts", 62, 74),
          { runtime: { db: media }, input: frame, budget, current: null });
        break;
      case "publish": await create(media, workId, "localized"); break;
      case "commit":
        await commit(frame);
        break;
      default: assert.fail(action);
    }
    const work = DB.db.prepare("SELECT enabled_locales_json FROM works WHERE id=?").get(workId);
    const head = DB.db.prepare("SELECT locales_json FROM work_language_sync WHERE work_id=?").get(workId);
    assert.deepEqual(JSON.parse(work.enabled_locales_json), state.committed ? ["ja"] : ["ja", "en"]);
    assert.equal(head?.locales_json, work.enabled_locales_json);
    const used = media.db.prepare("SELECT locale FROM banner_variants ORDER BY locale").all();
    assert.deepEqual(used.map(r => r.locale), state.english ? ["en", "ja"] : []);
  }
}

test("Circle and User purge: one millisecond before and at 30 days", async t => {
  const DB = database("account", t);
  DB.db.prepare(`INSERT INTO circles(id,name,created_at,updated_at,status,deletion_requested_at)
    VALUES (?,'demo',1,1,'deletion_requested',?)`).run(circleId, start);
  DB.db.prepare(`INSERT INTO users(id,email,email_verified_at,display_name,webauthn_user_id,
    created_at,updated_at,status,deletion_requested_at)
    VALUES ('user','demo@example.org',1,'demo','demo',1,1,'deletion_requested',?)`).run(start);
  const file = core + "deletion.ts";
  for (const [subject, id, begin, end] of [["Circle", circleId, 24, 45], ["User", "user", 47, 73]]) {
    for (const offset of [-1, 0]) {
      const now = () => start + 30 * 86400000 + offset;
      const result = await block([lines(file, 5, 6), lines(file, 15, 18), lines(file, begin, end),
        "return purge" + subject + "(env, item, now() - RETENTION_MS);"].join("\n"),
        { env: { DB }, item: { id, deletion_requested_at: start }, now });
      assert.equal(result, offset === 0 ? 1 : 0, subject);
    }
  }
});

const replays = new Map([
  ["I1.grace", [3, replayCircle]], ["I1.generation", [3, replayCircle]],
  ["I1.orphan", [7, replayCircle]], ["I2.locale", [3, replayLanguages]],
]);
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
      assert.equal(inv.status, replays.has(inv.id) ? "COUNTEREXAMPLE" : "PROVED");
      if (inv.status === "PROVED") assert.ok(report.mutantChecks.some(m => m.targetInvariantId === inv.id), inv.id);
    }
    console.log(spec.id, report.exploredStates, report.exploredTransitions, report.mutantChecks.length,
      report.invariants.map(i => i.id + "=" + i.status).join(" "));
  });
  for (const inv of report.invariants.filter(i => replays.has(i.id))) {
    const [depth, run] = replays.get(inv.id);
    test(inv.id + " " + inv.trace.map(n => n.action).join(" -> "), async t => {
      assert.equal(inv.trace.length - 1, depth);
      await run(t, inv.trace);
    });
  }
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
