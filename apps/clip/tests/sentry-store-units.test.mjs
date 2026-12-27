import assert from "node:assert/strict";
import { test } from "node:test";
import { createImporter, PROJECT_ID, PROJECT_B_ID, workerPlugins } from "./v3-harness.mjs";

const load = createImporter(null, workerPlugins);
const { enqueueR2DeletionStatements } = await load("../../packages/clip-core/src/budget-governor.ts");
const project = await load("../../packages/clip-core/src/sentry-project-store.ts");
const { validateLogsetUrl } = await load("../../packages/clip-core/src/sentry-release-store.ts");
const { collectEventR2DeletionEntries } = await load("../../packages/clip-core/src/sentry-store-shared.ts");
const { isTextPreviewableAttachment } = await load("../../packages/clip-core/src/sentry-issues-store.ts");
const { accountDeletionSchema } = await load("../../packages/clip-core/src/sentry-feedback-store.ts");

test("project endpoints encode the project once and keep the account origin separate", () => {
  for (const suffix of ["", "/", "///"]) {
    const env = { APP_ORIGIN: "https://clip.test:8443" + suffix, ACCOUNT_ORIGIN: "https://account.test" + suffix };
    assert.equal(project.ingestEndpointFor(env, "a/b"), "https://clip.test:8443/ingest/v1/a%2Fb");
    assert.equal(project.envelopeEndpointFor(env, "a/b"), "https://clip.test:8443/api/a%2Fb/envelope/");
    assert.equal(project.storeEndpointFor(env, "a/b"), "https://clip.test:8443/api/a%2Fb/store/");
    assert.equal(project.dsnUrlFor(env, "key", "a/b"), "https://key@clip.test:8443/a%2Fb");
    assert.equal(project.dsnHintFor(env, "1234", "a/b"), "https://****1234@clip.test:8443/a%2Fb");
    assert.equal(project.mcpEndpointFor(env), "https://account.test/mcp");
  }
});

test("release links require the exact HTTPS origin without credentials", () => {
  const origin = "https://log.test";
  assert.equal(validateLogsetUrl(" https://LOG.test/p/demo ", origin), origin + "/p/demo");
  assert.equal(validateLogsetUrl(origin + "/other", origin), origin + "/other");
  for (const url of ["https://log.test.example/p/demo", "http://log.test/p/demo",
    "https://user@log.test/p/demo", "https://log\u0000.test/p/demo", origin + "/" + "a".repeat(500)]) {
    assert.throws(() => validateLogsetUrl(url, origin), { status: 422, code: "INVALID_LOGSET_URL" });
  }
});

test("deletion preserves each reference with its bucket and byte count, skipping empty keys", () => {
  const entries = collectEventR2DeletionEntries([
    { r2_event_key: "payload", r2_event_bytes: 12, r2_minidump_key: "dump", r2_minidump_bytes: 7,
      attachments_json: JSON.stringify([{ r2Key: "log", sizeBytes: 3 }, { r2Key: "" }, { r2Key: "log" }]) },
    { r2_event_key: null, r2_minidump_key: "", attachments_json: "invalid" },
  ]);
  assert.deepEqual(entries, [
    { bucket: "events", r2Key: "payload", sizeBytes: 12 },
    { bucket: "ingest_raw", r2Key: "dump", sizeBytes: 7 },
    { bucket: "events", r2Key: "log", sizeBytes: 3 },
    { bucket: "events", r2Key: "log", sizeBytes: 0 },
  ]);
});

test("the deletion queue counts each object once per bucket", () => {
  const row = {
    r2_event_key: "same", r2_event_bytes: 12, r2_minidump_key: "same", r2_minidump_bytes: 7,
    attachments_json: JSON.stringify([{ r2Key: "log", sizeBytes: 3 }]),
  };
  const db = { prepare: () => ({ bind: (...values) => values }) };
  const queued = enqueueR2DeletionStatements(db, collectEventR2DeletionEntries([row, row]), 100);
  assert.deepEqual(queued, [["events", "same", 100, 12], ["ingest_raw", "same", 100, 7], ["events", "log", 100, 3]]);
});

test("attachment preview accepts sanitized data, text MIME or a known text extension", () => {
  const preview = (filename, contentType, sanitized = false) =>
    isTextPreviewableAttachment({ filename, contentType, sanitized });
  assert.equal(preview("data", "text/plain"), true);
  assert.equal(preview("data", "APPLICATION/JSON"), true);
  assert.equal(preview("error.LOG", "application/octet-stream"), true);
  assert.equal(preview("dump.bin", "application/octet-stream", true), true);
  assert.equal(preview("dump.bin", "application/octet-stream"), false);
  assert.equal(preview("log.txt.exe", "invalid"), false);
});

test("account deletion distinguishes a circle from a work and requires the event timestamp", () => {
  const work = { type: "work.deleted", circleId: PROJECT_ID, workId: PROJECT_B_ID, occurredAt: 1 };
  const circle = { ...work, type: "circle.deleted", workId: null };
  for (const event of [work, circle]) assert.deepEqual(accountDeletionSchema.parse(event), event);
  for (const event of [{ ...work, type: "user.deleted" }, { ...work, workId: null },
    { ...circle, workId: PROJECT_ID }, { ...work, occurredAt: undefined }, { ...work, circleId: undefined }]) {
    assert.equal(accountDeletionSchema.safeParse(event).success, false);
  }
});
