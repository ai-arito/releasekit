import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { CIRCLE_ID } from "./account-fixture.mjs";
import {
  PROJECT_ID, buildBinaryEnvelope, clipWorker, createImporter, loadMigrations, rawPlugins,
} from "./v3-harness.mjs";

test("Clip tools restrict raw events and feedback to readers with both permissions", async (t) => {
  const clip = await createImporter(null, rawPlugins)(clipWorker);
  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: "clip-scope", compatibilityDate: "2026-12-01", modules: true,
      script: "export default {}", d1Databases: { DB: "scope" },
      r2Buckets: { CLIP_EVENTS: "events", CLIP_SYMBOLS: "symbols" },
    }],
  }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const migrate = await loadMigrations();
  await migrate(db);
  const bucket = await mf.getR2Bucket("CLIP_EVENTS");
  const env = {
    DB: db, CLIP_EVENTS: bucket, CLIP_SYMBOLS: await mf.getR2Bucket("CLIP_SYMBOLS"),
    TOKEN_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    APP_ORIGIN: "https://clip.releasekit.example.com", ACCOUNT_ORIGIN: "https://releasekit.app",
  };
  const scope = { circleId: CIRCLE_ID, projectId: PROJECT_ID };
  await clip.getProjectSetup(env, scope);
  const message = "Player feedback text";
  for (const [type, payload] of [
    ["event", {
      event_id: "ab".repeat(16), platform: "javascript", extra: { checkpoint: "context-marker" }, tags: { checkpoint: "raw-marker" },
      exception: { values: [{ type: "TypeError", value: "Stage failed" }] },
    }],
    ["feedback", {
      event_id: "cd".repeat(16), tags: { checkpoint: "feedback-marker" },
      contexts: {
        feedback: { message, name: "Player", contact_email: "player@example.org" },
        game: { scene: "private-scene" },
      },
    }],
  ]) {
    const items = [{ header: { type }, payload }];
    if (type === "event") {
      items.push({ header: { type: "attachment", filename: "stage.log", content_type: "text/plain" },
        payload: Buffer.from("private log excerpt") });
    }
    await clip.processSentryEnvelopeBytes(env, scope, buildBinaryEnvelope({ event_id: payload.event_id }, items));
  }
  const { id: eventId, issue_id: issueId } = await db.prepare("SELECT id, issue_id FROM error_events").first();
  const feedbackId = await db.prepare("SELECT id FROM feedback_reports").first("id");
  const issue = { ...scope, issueId };
  const inputs = {
    list_issue_events: issue, get_event: { ...scope, eventId }, get_crash_forensics: issue,
    export_issues_for_ai: scope, list_feedback: scope, get_feedback: { ...scope, feedbackId },
  };
  let reads = 0;
  const toolsEnv = { ...env, CLIP_EVENTS: { get(...args) { reads++; return bucket.get(...args); } } };
  function caller(...permissions) {
    const circle = { id: CIRCLE_ID, name: "Circle", permissions, works: [{ id: PROJECT_ID, name: "Game" }] };
    return (tool, input = inputs[tool]) => clip.executeClipTool(toolsEnv, { circles: [circle] }, tool, input);
  }

  for (const permission of ["clip.view", "clip.raw.view"]) {
    await t.test(permission + " alone cannot read raw tools", async () => {
      const call = caller(permission);
      for (const name of Object.keys(inputs)) {
        await assert.rejects(call(name), { status: 403, code: "PERMISSION_REQUIRED" }, name);
      }
    });
  }

  await t.test("viewers retain summaries without fetching the full event", async () => {
    const call = caller("clip.view");
    assert.equal((await call("list_projects", { circleId: CIRCLE_ID })).projects[0].projectId, PROJECT_ID);
    const summary = (await call("list_issues", scope)).items[0];
    assert.equal(summary.id, issueId);
    assert.deepEqual(summary.sampleContext, {});
    const before = reads;
    const detail = await call("get_issue", issue);
    assert.equal(reads, before);
    assert.equal(detail.issue.id, issueId);
    assert.deepEqual(detail.events, []);
    assert.doesNotMatch(JSON.stringify(detail), /raw-marker|context-marker|private log excerpt/);
  });

  await t.test("raw readers receive full details and feedback", async () => {
    const call = caller("clip.view", "clip.raw.view");
    const before = reads;
    const detail = await call("get_issue", issue);
    assert.ok(reads > before);
    assert.equal(detail.events[0].id, eventId);
    assert.ok(detail.events[0].fullEvent);
    assert.equal(detail.issue.sampleContext.checkpoint, "context-marker");
    assert.match(JSON.stringify(detail.aiContext), /raw-marker/);
    assert.equal((await call("list_issue_events")).items[0].id, eventId);
    assert.equal((await call("get_event")).id, eventId);
    assert.match((await call("get_crash_forensics")).attachments[0].textExcerpt, /private log excerpt/);
    for (const format of ["markdown", "json"]) {
      const report = await call("export_issues_for_ai", { ...scope, format });
      assert.match(JSON.stringify(report.issues), /raw-marker/);
    }
    assert.equal((await call("list_feedback")).items[0].message, message);
    assert.equal((await call("get_feedback")).feedback.message, message);
  });

  const manager = caller("clip.view", "clip.manage");
  const rawManager = caller("clip.view", "clip.raw.view", "clip.manage");

  await t.test("issue updates only return sample context to raw readers", async () => {
    const updated = await manager("update_issue", { ...issue, status: "resolved", note: "Fixed" });
    assert.equal(updated.status, "resolved");
    assert.equal(updated.note, "Fixed");
    assert.deepEqual(updated.sampleContext, {});
    assert.doesNotMatch(JSON.stringify(updated), /context-marker/);

    const full = await rawManager("update_issue", { ...issue, note: "Verified" });
    assert.equal(full.status, "resolved");
    assert.equal(full.sampleContext.checkpoint, "context-marker");
  });

  await t.test("feedback updates preserve triage but restrict player details", async () => {
    const input = { ...scope, feedbackId };
    const updated = await manager("update_feedback", { ...input, status: "ignored", note: "Duplicate" });
    assert.equal(updated.id, feedbackId);
    assert.equal(updated.status, "ignored");
    assert.equal(updated.note, "Duplicate");
    assert.deepEqual(Object.keys(updated).sort(), [
      "id", "circleId", "projectId", "externalId", "associatedEventId", "gameVersion", "environment",
      "engine", "status", "note", "occurredAt", "receivedAt", "createdAt", "updatedAt",
    ].sort());

    const full = await rawManager("update_feedback", { ...input, status: "open" });
    assert.equal(full.note, "Duplicate");
    assert.equal(full.message, message);
    assert.equal(full.contactName, "Player");
    assert.equal(full.contactEmail, "player@example.org");
    assert.equal(full.tags.checkpoint, "feedback-marker");
    assert.equal(full.contexts.game.scene, "private-scene");
  });
});
