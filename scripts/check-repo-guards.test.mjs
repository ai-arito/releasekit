import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./check-repo-guards.mjs", import.meta.url));
const store = "packages/clip-core/src/sentry-issues-store.ts";
const config = "apps/clip/wrangler.example.jsonc";
const model = "scripts/formal-invariants/run.mjs";
const workers = {
  "apps/account/worker/core/http.ts": "export function errorResponse(c, e) { return transientD1Response(e) }",
  "apps/banner/worker/core/http.ts": "export function errorResponse(c, e) { return transientD1Response(e) }",
  "apps/clip/worker/routes/browser.ts": "domainBrowser.onError((e, c) => transientD1Response(e))",
  "apps/li1/worker/index.ts": "app.onError((e, c) => transientD1Response(e))",
};
const helper = 'import { transientD1Response } from "@service-arito/brand"; ';
const valid = {
  [store]: "function issueUpdateStatement() { return 'UPDATE error_issues SET status = ?' }",
  [config]: '{ // example\n "containers": [{"rollout_active_grace_period": 300}], }',
  [model]: "export const KNOWN_COUNTEREXAMPLES = new Set([]);",
  ...Object.fromEntries(Object.entries(workers).map(([file, body]) => [file, helper + body])),
};

function run(root) {
  const result = spawnSync(process.execPath, [cli, root], { encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

test("current repository", () => {
  const result = run(dirname(dirname(cli)));
  assert.equal(result.status, 0, result.stderr);
});

function fixture(path, contents, reason) {
  test(`${path} ${reason ? "rejects" : "accepts"} ${contents.slice(-48)}`, t => {
    const root = mkdtempSync(join(tmpdir(), "repo-guards-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const [file, text] of Object.entries({ ...valid, [path]: contents })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    const { status, stderr } = run(root);
    if (!reason) return assert.equal(status, 0, stderr);
    assert.equal(status, 1, stderr);
    assert.ok(stderr.startsWith(path + ":"), stderr);
    assert.match(stderr, /:\d+: .+/);
    assert.match(stderr, reason);
    assert.equal(stderr.trim().split("\n").length, 1, stderr);
  });
}

fixture(store, 'db.prepare("UPDATE error_issues SET " + "status = ? WHERE id = ?")', /ignored/);
fixture(store, valid[store] + "\nconst merge = `UPDATE error_issues SET affected_users_count = (SELECT COUNT(*) FROM error_issue_reporters WHERE issue_id = ?), status = ? WHERE id = ?`", /ignored/);
fixture(store, "const ingestStatus = `status = ?`; db.prepare(`UPDATE error_issues SET ${ingestStatus} WHERE id = ?`)", /ignored/);
fixture(store, "db.prepare(`UPDATE error_issues SET status = ?, resolved_at = CASE WHEN status = 'ignored' THEN resolved_at END`)", /ignored/);
for (const [path, body] of Object.entries(workers)) {
  fixture(path, helper + body.replace("transientD1Response(e)", "null") + "; function unrelated(e) { return transientD1Response(e) }", /503/);
}
for (const value of [undefined, 0, -1, 1.5, "300", 604801]) {
  fixture(config, JSON.stringify({ containers: [{ rollout_active_grace_period: 300 }, { rollout_active_grace_period: value }] }), /rollout_active_grace_period/);
}
fixture(model, 'export const KNOWN_COUNTEREXAMPLES = new Set(["I9-expiry"]);', /KNOWN_COUNTEREXAMPLES/);
for (const path of ["build.log", ".shared-ui-release/ui.tgz", "apps/clip/dist/client.js"]) {
  fixture(path, "artifact", /git/);
}

fixture("apps/clip/worker/update.ts", 'db.prepare("UPDATE error_issues SET status = ?")', /ignored/);
fixture(store, 'db.prepare("UPDATE /* ingest */ error_issues -- note\\n SET status = ?")', /ignored/);
fixture(store, 'db.prepare(\'UPDATE error_issues SET "status" = ?\')', /ignored/);
fixture(store, 'db.prepare("UPDATE error_issues SET `status` = ?")', /ignored/);
fixture(store, 'let col = "count = ?"; col = "status = ?"; db.prepare("UPDATE error_issues SET " + col)', /ignored/);
fixture(store, 'const col = flag ? "count = ?" : "status = ?"; db.prepare("UPDATE error_issues SET " + col)', /ignored/);
fixture(store, 'const cols = ["count = ?", "status = ?"]; db.prepare("UPDATE error_issues SET " + cols.join(", "))', /ignored/);
fixture(store, 'db.prepare("UPDATE error_issues SET " + ["status = ?"].join(", "))', /ignored/);
fixture(config, valid[config] + " // end");
fixture(config, '{"vars":{"containers":"value"},"env":{"prod":{"containers":[{"rollout_active_grace_period":604800}]}}}');
fixture(config, '{"env":{"prod":{"containers":[{}]}}}', /rollout_active_grace_period/);

test("strict verification runs models through a directory link", t => {
  const root = mkdtempSync(join(tmpdir(), "invariants-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const link = join(root, "repo");
  symlinkSync(dirname(dirname(cli)), link, "junction");
  const result = spawnSync(process.execPath, [join(link, model), "--strict"], { encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /mutants: \d+\/\d+ caught/);
});
