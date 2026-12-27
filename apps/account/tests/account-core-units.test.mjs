import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";
import { Hono } from "hono";

const { outputFiles } = buildSync({
  stdin: {
    resolveDir: resolve(import.meta.dirname, "../worker/core"),
    contents: [
      'export { ApiError, errorResponse, isTransientD1Error } from "./http";',
      'export { assertAssignableRole, assertAssignablePermissions } from "./permissions";',
      'export { safeInternalNavHref } from "./internal-nav";',
    ].join("\n"),
  },
  alias: { "@service-arito/brand": resolve(import.meta.dirname, "../../../packages/brand/src") },
  bundle: true, platform: "node", format: "cjs", write: false,
  external: ["cloudflare:workers"],
});
const core = {};
new Function("module", "require", outputFiles[0].text)(core, createRequire(import.meta.url));
const { ApiError, errorResponse, isTransientD1Error, assertAssignableRole, assertAssignablePermissions, safeInternalNavHref } = core.exports;

function respond(error) {
  const app = new Hono();
  app.get("/", (c) => {
    c.set("requestId", "req-1");
    return errorResponse(c, error);
  });
  return app.request("/");
}

test("API errors preserve details, request ID and response headers", async () => {
  const response = await respond(new ApiError(429, "LIMIT", "slow down", { limit: 2 }, { "Retry-After": "30" }));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "30");
  assert.deepEqual(await response.json(), {
    error: { code: "LIMIT", message: "slow down", details: { limit: 2 }, requestId: "req-1" },
  });
});

test("D1 overload returns a non-cacheable retry response without leaking database errors", async () => {
  const response = await respond(new Error("D1_ERROR: query", { cause: new Error("D1 DB is overloaded") }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Retry-After"), "5");
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const { error } = await response.json();
  assert.equal(error.code, "DATABASE_OVERLOADED");
  assert.equal(error.requestId, "req-1");
  assert.doesNotMatch(error.message, /D1/);
  assert.equal(isTransientD1Error(new Error("D1_ERROR: internal error: SQLITE_CONSTRAINT")), false);
  assert.equal(isTransientD1Error(new Error("Network connection lost")), false);
});

test("admins cannot assign ownership or permissions they lack", () => {
  const auth = { role: "admin", permissions: new Set(["banner.view"]) };
  assertAssignableRole(auth, "admin");
  assert.throws(() => assertAssignableRole(auth, "owner"), { status: 403, code: "OWNER_ROLE_REQUIRED" });
  assertAssignablePermissions(auth, ["banner.view"]);
  assert.throws(() => assertAssignablePermissions(auth, ["banner.view", "banner.update"]),
    { status: 403, code: "PERMISSION_ESCALATION", details: { permission: "banner.update" } });
});

test("internal navigation allows local paths and credential-free HTTPS", () => {
  assert.equal(safeInternalNavHref(" /app "), "/app");
  assert.equal(safeInternalNavHref("https://example.org"), "https://example.org");
  for (const href of ["//example.org", "/\\example.org", "/a\nb", "http://example.org", "https://a@example.org"]) {
    assert.equal(safeInternalNavHref(href), null);
  }
});
