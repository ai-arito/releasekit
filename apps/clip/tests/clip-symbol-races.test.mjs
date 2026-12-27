import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createImporter, loadMigrations, workerPlugins } from "./v3-harness.mjs";

const load = createImporter(null, workerPlugins);
const { persistDebugFile } = await load("../../packages/clip-core/src/debug-file-store.ts");
const { planAndRotateProjectSymbols } = await load("../../packages/clip-core/src/symbol-rotation.ts");
const migrate = await loadMigrations();
const scope = { projectId: "p", circleId: "c" };

async function fixture(t) {
  const mf = new Miniflare(convertV4MiniflareOptions({ workers: [{
    name: "symbols", compatibilityDate: "2026-12-01", modules: true, script: "export default {}",
    d1Databases: ["DB"], r2Buckets: ["SYMBOLS"],
  }] }));
  t.after(() => mf.dispose());
  const DB = await mf.getD1Database("DB");
  const bucket = await mf.getR2Bucket("SYMBOLS");
  await migrate(DB);
  const env = { DB, CLIP_SYMBOLS: bucket };
  const upload = (size, overrides = {}, debugId = "alpha") => {
    const bytes = new Uint8Array(size);
    return persistDebugFile({ ...env, ...overrides }, scope, {
      bytes, debugId, kind: "map", fileType: "sourcemap", objectName: "app.map",
      sha256: createHash("sha256").update(bytes).digest("hex"), codeId: null, arch: "js",
      release: debugId === "old" ? "v1" : "v2",
    });
  };
  const evict = () => planAndRotateProjectSymbols(env, {
    projectId: "p", incomingBytes: 561, globalReserveBytes: 561, existingSize: 0,
    incomingRelease: "v3", projectMaxBytes: 561, globalMaxBytes: 10000,
  });
  const during = (method, race) => ({ CLIP_SYMBOLS: {
    head: key => bucket.head(key), put: (...args) => bucket.put(...args), delete: key => bucket.delete(key),
    async [method](...args) {
      const result = await bucket[method](...args);
      await race();
      return result;
    },
  } });
  const check = async sizes => {
    const rows = (await DB.prepare("SELECT debug_id, r2_key, size_bytes FROM debug_files").all()).results;
    assert.deepEqual(Object.fromEntries(rows.map(r => [r.debug_id, r.size_bytes])), sizes);
    const objects = (await bucket.list()).objects;
    assert.deepEqual(objects.map(o => o.key).sort(), rows.map(r => r.r2_key).sort());
    const total = await DB.prepare("SELECT total_bytes FROM r2_storage_usage WHERE bucket='symbols'").first("total_bytes");
    assert.equal(total, objects.reduce((sum, o) => sum + o.size, 0));
    assert.equal(await DB.prepare("SELECT COUNT(*) AS n FROM r2_deletion_queue").first("n"), 0);
  };
  return { upload, evict, during, check };
}

test("A: rejected replacement keeps the older release", async t => {
  const { upload, check } = await fixture(t);
  await upload(409, {}, "old");
  await upload(561);
  await assert.rejects(upload(662, { CLIP_MAX_SYMBOLS_BYTES: "970", CLIP_PROJECT_SYMBOLS_MAX_BYTES: "970" }),
    { status: 413, code: "SYMBOL_STORAGE_FULL" });
  await check({ old: 409, alpha: 561 });
});

for (const [probe, method, replace] of [
  ["B1", "put", false], ["B2", "put", true], ["C", "head", false], ["C2", "head", true],
]) {
  test(`${probe}: ${method} overlaps ${replace ? "replacement" : "eviction"}`, async t => {
    const { upload, evict, during, check } = await fixture(t);
    await upload(561);
    const size = method === "head" ? 561 : 662;
    await upload(size, during(method, replace ? () => upload(600) : evict));
    await check({ alpha: size });
  });
}
