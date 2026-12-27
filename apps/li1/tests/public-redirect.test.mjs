import { checkDestinations, loadCore, origins } from "./destination.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

test("link destinations reject local hosts and allow public addresses", () => {
  const { normalizeDestinationUrl } = loadCore("packages/li1-core/src/links.ts");
  checkDestinations(url => normalizeDestinationUrl(url, origins));
});

test("redirects honor schedule boundaries without cron and preserve manual edits", async (t) => {
  const root = resolve(import.meta.dirname, "..");
  const modulesRoot = resolve(root, "dist/releasekit_li1");
  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: "releasekit-li1",
      modulesRoot,
      modules: ["index.js", ...readdirSync(modulesRoot, { recursive: true })
        .filter(file => file !== "index.js" && file.endsWith(".js"))]
        .map(file => ({ type: "ESModule", path: resolve(modulesRoot, file) })),
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      bindings: { SHORT_ORIGIN: "https://links.releasekit.example.com" },
      d1Databases: { DB: "redirect-test" },
      ratelimits: { PUBLIC_REDIRECT_LIMITER: { namespace_id: "4304", simple: { limit: 100, period: 60 } } },
    }],
  }));
  try {
    await t.test("preflight allows only Accept and Content-Type", async () => {
      const response = await mf.dispatchFetch("https://links.releasekit.example.com/example", {
        method: "OPTIONS",
        headers: {
          Origin: "https://example.com",
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "Authorization, X-Custom, Content-Type",
        },
      });
      assert.equal(response.status, 204);
      assert.equal(response.headers.get("Access-Control-Allow-Headers"), "Accept, Content-Type");
      assert.doesNotMatch(response.headers.get("Vary") ?? "", /access-control-request-headers/i);
    });

    const db = await mf.getD1Database("DB");
    for (const file of readdirSync(resolve(root, "migrations")).filter(f => f.endsWith(".sql")).sort()) {
      const sql = readFileSync(resolve(root, "migrations", file), "utf8");
      await db.batch(unstable_splitSqlQuery(sql).map(stmt => db.prepare(stmt)));
    }
    await db.prepare("INSERT INTO links (id,code,circle_id,destination_url,created_by_user_id,created_at,updated_at) VALUES ('1','example','11111111-1111-4111-8111-111111111111','https://example.com/base','user',1,1)").run();
    const check = async (path, limit) => {
      const res = await mf.dispatchFetch("https://links.releasekit.example.com/example", { redirect: "manual", headers: { "CF-Connecting-IP": "192.0.2.1" } });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("Location"), "https://example.com/" + path);
      const ttl = Number(/s-maxage=(\d+)/.exec(res.headers.get("Cache-Control"))[1]);
      assert.ok(ttl <= limit && ttl >= limit - 2);
      assert.equal(res.headers.get("Cloudflare-CDN-Cache-Control"), "public, max-age=" + ttl);
      assert.match(res.headers.get("Cache-Control"), new RegExp("max-age=" + Math.min(60, ttl) + ","));
      assert.ok(res.headers.get("Cache-Tag").includes("li1-link-"));
    };
    const { updateLink } = loadCore("packages/li1-core/src/links.ts");
    const runtime = { db, ...origins, limitOperation() {}, flushPublicCachePurges() {} };
    const auth = { account: { id: "user" }, circles: [{ id: "11111111-1111-4111-8111-111111111111", permissions: ["link.update"], works: [] }] };
    const edit = patch => updateLink(runtime, auth, { linkId: "1", ...patch });
    await check("base", 300);
    const now = Date.now();
    await db.prepare("INSERT INTO link_schedules SELECT 's',id,circle_id,'https://example.com/sale',?,?,NULL,NULL,'user',1 FROM links").bind(now + 30000, now + 50000).run();
    await edit({ destinationUrl: "https://example.com/early" });
    await check("early", 30);
    await db.prepare("UPDATE link_schedules SET switch_at = 1, revert_at = ?").bind(Date.now() + 50000).run();
    await edit({ memo: "Keep this schedule" });
    await check("sale", 50);
    await db.prepare("UPDATE link_schedules SET revert_at = 2").run();
    await check("early", 300);
    await db.prepare("UPDATE link_schedules SET switched_at = 1, revert_url = 'https://example.com/base'").run();
    await db.prepare("UPDATE links SET destination_url = 'https://example.com/sale'").run();
    await check("base", 300);
    await edit({ destinationUrl: "https://example.com/manual" });
    assert.equal(await db.prepare("SELECT switched_at FROM link_schedules").first("switched_at"), 1);
    await check("manual", 300);

    await db.prepare("UPDATE cache_purge_slot SET attempted_at = ?").bind(Date.now()).run();
    const worker = await mf.getWorker();
    const cron = async () => {
      const result = await worker.scheduled({ cron: "*/30 * * * *", scheduledTime: Date.now() });
      assert.equal(result.outcome, "ok");
      assert.equal(await db.prepare("SELECT * FROM link_schedules").first(), null);
    };
    await cron();
    await check("manual", 300);

    const schedule = () => db.prepare("INSERT INTO link_schedules SELECT 's',id,circle_id,'https://example.com/sale',1,NULL,NULL,NULL,'user',1 FROM links").run();
    await schedule();
    await edit({ destinationUrl: "https://example.com/late" });
    await check("late", 300);
    await cron();
    await check("late", 300);

    await schedule();
    await cron();
    assert.equal(await db.prepare("SELECT destination_url FROM links").first("destination_url"), "https://example.com/sale");
    assert.match(await db.prepare("SELECT tag FROM cache_purges").first("tag"), /^li1-link-/);
    await check("sale", 300);
  } finally {
    await mf.dispose();
  }
});
