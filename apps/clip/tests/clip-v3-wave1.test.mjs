import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { build as esbuild } from "esbuild";
import { CIRCLE_ID, USER_ID, clipRuntime, seedAccount } from "./account-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const tmpDir = resolve(repo, "test-results/wave1-unit-bundles");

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

const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_B_ID = "33333333-3333-4333-8333-333333333333";
const SESSION_TOKEN = "wave1-session-token-value-1234567890";
const TOKEN_ENCRYPTION_KEY = "DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";

async function importTs(relPath) {
  await mkdir(tmpDir, { recursive: true });
  const outFile = resolve(tmpDir, `${relPath.replace(/[^a-zA-Z0-9]/g, "_")}.mjs`);
  await esbuild({
    entryPoints: [resolve(repo, relPath)],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    outfile: outFile,
    plugins: [
      {
        name: "raw-text",
        setup(build) {
          build.onResolve({ filter: /\?raw$/ }, (args) => ({
            path: resolve(args.resolveDir, args.path.replace(/\?raw$/, "")),
            namespace: "raw-text",
          }));
          build.onLoad({ filter: /.*/, namespace: "raw-text" }, async (args) => ({
            contents: await readFile(args.path, "utf8"),
            loader: "text",
          }));
        },
      },
      {
        name: "stub-sentry-cf",
        setup(build) {
          build.onResolve({ filter: /^@sentry\/cloudflare$/ }, () => ({
            path: "@sentry/cloudflare",
            namespace: "stub",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: "export function captureException() {}",
            loader: "js",
          }));
        },
      },
    ],
  });
  return import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
}

function encodeMsgpack(value) {
  const chunks = [];
  const writeU16 = (b, v) => {
    const buf = Buffer.alloc(3);
    buf[0] = b;
    buf.writeUInt16BE(v, 1);
    chunks.push(buf);
  };
  const writeU32 = (b, v) => {
    const buf = Buffer.alloc(5);
    buf[0] = b;
    buf.writeUInt32BE(v, 1);
    chunks.push(buf);
  };
  const visit = (v) => {
    if (v === null || v === undefined) {
      chunks.push(Buffer.from([0xc0]));
    } else if (typeof v === "boolean") {
      chunks.push(Buffer.from([v ? 0xc3 : 0xc2]));
    } else if (typeof v === "number") {
      if (Number.isInteger(v) && v >= 0 && v <= 0x7f) {
        chunks.push(Buffer.from([v]));
      } else if (Number.isInteger(v) && v >= 0 && v <= 0xffffffff) {
        writeU32(0xce, v);
      } else {
        const buf = Buffer.alloc(9);
        buf[0] = 0xcb;
        buf.writeDoubleBE(v, 1);
        chunks.push(buf);
      }
    } else if (typeof v === "string") {
      const strBuf = Buffer.from(v, "utf8");
      if (strBuf.length <= 31) {
        chunks.push(Buffer.from([0xa0 | strBuf.length]), strBuf);
      } else if (strBuf.length <= 0xff) {
        chunks.push(Buffer.from([0xd9, strBuf.length]), strBuf);
      } else {
        writeU16(0xda, strBuf.length);
        chunks.push(strBuf);
      }
    } else if (Array.isArray(v)) {
      if (v.length <= 15) {
        chunks.push(Buffer.from([0x90 | v.length]));
      } else {
        writeU16(0xdc, v.length);
      }
      for (const item of v) visit(item);
    } else if (typeof v === "object") {
      const entries = Object.entries(v);
      if (entries.length <= 15) {
        chunks.push(Buffer.from([0x80 | entries.length]));
      } else {
        writeU16(0xde, entries.length);
      }
      for (const [k, val] of entries) {
        visit(k);
        visit(val);
      }
    }
  };
  visit(value);
  return Buffer.concat(chunks);
}

function buildBinaryEnvelope(headerObj, items) {
  const parts = [Buffer.from(`${JSON.stringify(headerObj)}\n`, "utf8")];
  for (const item of items) {
    const payloadBuf = Buffer.isBuffer(item.payload)
      ? item.payload
      : Buffer.from(typeof item.payload === "string" ? item.payload : JSON.stringify(item.payload), "utf8");
    const itemHeader = { ...item.header, length: payloadBuf.byteLength };
    parts.push(Buffer.from(`${JSON.stringify(itemHeader)}\n`, "utf8"));
    parts.push(payloadBuf);
    parts.push(Buffer.from("\n", "utf8"));
  }
  return Buffer.concat(parts);
}

async function buildMultipartRequestInit(form) {
  const req = new Request("https://multipart.local/minidump", { method: "POST", body: form });
  const contentType = req.headers.get("content-type");
  const body = Buffer.from(await req.arrayBuffer());
  return { contentType, body };
}

async function runMigrationSql(db, sqlText) {
  const statements = sqlText
    .split(/\r?\n/u)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const sql of statements) {
    await db.prepare(sql).run();
  }
}

async function startWave1MockSymbolicator() {
  const state = {
    transient503: false,
    calls: [],
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyBuf = Buffer.concat(chunks);
    const url = new URL(req.url, "http://127.0.0.1");

    if (url.pathname === "/minidump") {
      const bodyStr = bodyBuf.toString("latin1");
      state.calls.push({ endpoint: "/minidump", bytes: bodyBuf.byteLength });
      if (state.transient503) {
        res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "busy" }));
        return;
      }
      const isBeta = bodyStr.includes("CRASH_BETA");
      const payload = isBeta
        ? {
            status: "completed",
            crash_reason: "SIGSEGV",
            system_info: { os_name: "Windows", os_version: "11", cpu_arch: "x86_64" },
            modules: [],
            stacktraces: [
              {
                thread_id: 1,
                is_requesting: true,
                frames: [
                  { status: "symbolicated", instruction_addr: "0x7ff600002222", function: "AudioMixer::Render", filename: "src/audio/mixer.cpp", lineno: 91, in_app: true },
                ],
              },
            ],
          }
        : {
            status: "completed",
            crash_reason: "EXCEPTION_ACCESS_VIOLATION_READ",
            system_info: { os_name: "Windows", os_version: "11", cpu_arch: "x86_64" },
            modules: [],
            stacktraces: [
              {
                thread_id: 1,
                is_requesting: true,
                frames: [
                  { status: "symbolicated", instruction_addr: "0x7ff600001111", function: "RenderPipeline::Draw", filename: "src/render/pipeline.cpp", lineno: 42, in_app: true },
                ],
              },
            ],
          };
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
      return;
    }

    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    state,
    close: () => new Promise((r) => server.close(r)),
  };
}

test("Wave 1 Unit: P1-6 maskSensitiveText + scrubPiiText, P1-8 Godot grouping, App Hang, debug_meta 250 limit", async () => {
  const shared = await importTs("shared/clip-sentry.ts");
  const envMod = await importTs("worker/core/sentry-envelope.ts");

  // P1-6: Timestamps and non-IP colons must NOT become [IP]
  assert.equal(shared.maskSensitiveText("14:30:05 startup"), "14:30:05 startup");
  assert.equal(shared.maskSensitiveText("2026-12-03T14:30:05.123Z"), "2026-12-03T14:30:05.123Z");
  assert.equal(shared.maskSensitiveText("[14:30:05] frame"), "[14:30:05] frame");
  assert.equal(shared.maskSensitiveText("dead::beef symbol"), "dead::beef symbol");

  // P1-6: Real IPv6 must become [IP]
  assert.equal(shared.maskSensitiveText("peer fe80::1 failed"), "peer [IP] failed");
  assert.equal(shared.maskSensitiveText("addr 2001:0db8:85a3:0000:0000:8a2e:0370:7334"), "addr [IP]");
  assert.equal(shared.maskSensitiveText("http://[::1]:8080/health"), "http://[IP]:8080/health");
  assert.equal(shared.maskSensitiveText("v4mapped ::ffff:192.168.1.1"), "v4mapped [IP]");

  // P1-6: 4-part versions must NOT become [IP], real IPv4 must become [IP]
  assert.equal(shared.maskSensitiveText("os-kotone 0.1.3.0"), "os-kotone 0.1.3.0");
  assert.equal(shared.maskSensitiveText("v1.2.3.4"), "v1.2.3.4");
  assert.equal(shared.maskSensitiveText("version 1.2.3.4"), "version 1.2.3.4");
  assert.equal(shared.maskSensitiveText("Godot 4.3.0.1"), "Godot 4.3.0.1");
  assert.equal(shared.maskSensitiveText("os-kotone@1.2.3.4"), "os-kotone@1.2.3.4");
  assert.equal(shared.maskSensitiveText("1.2.3.4-beta"), "1.2.3.4-beta");
  assert.equal(shared.maskSensitiveText("1.2.3.4.5"), "1.2.3.4.5");
  assert.equal(shared.maskSensitiveText("connect 192.168.1.55:7777 / 10.0.0.2"), "connect [IP]:7777 / [IP]");

  // P1-6: User paths without trailing slash, spaced usernames, OneDrive, and UNC
  assert.equal(shared.maskSensitiveText("C:\\Users\\太郎 で落ちた"), "C:\\Users\\[USER] で落ちた");
  assert.equal(
    shared.maskSensitiveText("C:\\Users\\Taro Yamada\\AppData\\Local\\os-kotone\\save.dat"),
    "C:\\Users\\[USER]\\AppData\\Local\\os-kotone\\save.dat",
  );
  assert.equal(
    shared.maskSensitiveText("/Users/John Smith/Library/Logs/game.log"),
    "/Users/[USER]/Library/Logs/game.log",
  );
  assert.equal(
    shared.maskSensitiveText("/home/jane doe/.config/godot/app.log"),
    "/home/[USER]/.config/godot/app.log",
  );
  assert.equal(
    shared.maskSensitiveText("C:\\Documents and Settings\\John Doe\\Desktop\\crash.dmp"),
    "C:\\Documents and Settings\\[USER]\\Desktop\\crash.dmp",
  );
  assert.equal(
    shared.maskSensitiveText("C:\\Users\\太郎 で /tmp/a.log が開けない"),
    "C:\\Users\\[USER] で /tmp/a.log が開けない",
  );
  assert.equal(
    shared.maskSensitiveText("C:\\Users\\[USER]\\AppData\\Local\\os-kotone\\save.dat"),
    "C:\\Users\\[USER]\\AppData\\Local\\os-kotone\\save.dat",
    "maskSensitiveText must remain idempotent on masked spaced user paths",
  );
  assert.equal(
    shared.maskSensitiveText("C:\\Users\\[USER] で落ちた"),
    "C:\\Users\\[USER] で落ちた",
  );
  assert.equal(
    shared.maskSensitiveText("C:\\Users\\Alice\\OneDrive - Acme Corp\\Documents\\save.dat"),
    "C:\\Users\\[USER]\\OneDrive - [USER]\\Documents\\save.dat",
  );
  assert.equal(
    shared.maskSensitiveText("C:\\Users\\[USER]\\OneDrive - [USER]\\Documents\\save.dat"),
    "C:\\Users\\[USER]\\OneDrive - [USER]\\Documents\\save.dat",
    "maskSensitiveText must be idempotent",
  );
  assert.equal(
    shared.maskSensitiveText("\\\\FILESERVER01\\SecretShare\\save.dat"),
    "\\\\[HOST]\\[SHARE]\\save.dat",
  );
  assert.equal(
    shared.maskSensitiveText("\\\\?\\UNC\\srv\\share\\a.txt"),
    "\\\\?\\UNC\\[HOST]\\[SHARE]\\a.txt",
  );
  assert.equal(
    shared.maskSensitiveText("file://nas01/builds/game.zip"),
    "file://[HOST]/[SHARE]/game.zip",
  );
  assert.equal(
    shared.maskSensitiveText("\\\\?\\C:\\Users\\Alice\\game.exe"),
    "\\\\?\\C:\\Users\\[USER]\\game.exe",
  );

  // P1-6 Review #3: Email masking + linear-time ReDoS safety on long inputs without '@'
  assert.equal(
    shared.maskSensitiveText("mail user@example.com or alice.bob+tag@sub.example.co.jp"),
    "mail [EMAIL] or [EMAIL]",
  );
  const redosPayload = "1.".repeat(50_000);
  const t0 = performance.now();
  const redosOut = shared.maskSensitiveText(redosPayload);
  const elapsedMs = performance.now() - t0;
  assert.equal(redosOut, redosPayload);
  assert.ok(elapsedMs < 250, `maskSensitiveText took ${elapsedMs.toFixed(1)}ms on 100KiB ReDoS probe`);

  // P1-6: Unified scrubPiiText on event normalization & attachment scrubbing
  const norm = envMod.normalizeSentryEventPayload({
    message: "Steam 76561198012345678 Bearer supersecret1234 eyJhbGciOiJIUzI1NiJ9.payload_secret clip_sym_a.b.1.sig99",
    tags: { token: "clip_tok_secret12345" },
    contexts: { os: { name: "Windows", note: "C:\\Users\\太郎 で落ちた" } },
  });
  assert.ok(!norm.message.includes("76561198012345678"));
  assert.ok(!norm.message.includes("supersecret1234"));
  assert.ok(!norm.message.includes("payload_secret"));
  assert.ok(!norm.message.includes("sig99"));
  assert.ok(!norm.tags.token.includes("secret12345"));
  assert.equal(norm.contexts.os.note, "C:\\Users\\[USER] で落ちた");

  const scrubbedAtt = envMod.scrubAttachmentPayload(
    Buffer.from("id=76561198012345678 Authorization: Bearer mysecrettoken12345 clip_sym_x.y.1.zzz", "utf8"),
    "godot.log",
    "text/plain",
  );
  const attText = Buffer.from(scrubbedAtt.bytes).toString("utf8");
  assert.ok(!attText.includes("76561198012345678"));
  assert.ok(!attText.includes("mysecrettoken12345"));
  assert.ok(!attText.includes("clip_sym_"));

  // P1-8: Godot grouping differentiates messages within same function, while Unity preserves old grouping
  const godotFrames = [{ fn: "_ready", file: "res://scripts/main.gd", line: 10, col: null, raw: "", inApp: true }];
  const g1 = shared.buildFingerprintInputV3({
    engine: "godot",
    errorName: "GDScriptError",
    message: "push_error: Missing dialog key intro_01",
    frames: godotFrames,
    context: {},
    crashCategory: "managed_error",
  });
  const g2 = shared.buildFingerprintInputV3({
    engine: "godot",
    errorName: "GDScriptError",
    message: "push_error: Invalid save checksum",
    frames: godotFrames,
    context: {},
    crashCategory: "managed_error",
  });
  assert.notEqual(g1, g2, "Godot errors in same function with different messages must not collapse");

  const unityFrames = [{ fn: "Player.Hit", file: "Assets/Scripts/Player.cs", line: 10, col: null, raw: "", inApp: true }];
  const u1 = shared.buildFingerprintInputV3({
    engine: "unity",
    errorName: "NullReferenceException",
    message: "hp=10",
    frames: unityFrames,
    context: {},
    crashCategory: "managed_error",
  });
  const u2 = shared.buildFingerprintInputV3({
    engine: "unity",
    errorName: "NullReferenceException",
    message: "hp=20",
    frames: unityFrames,
    context: {},
    crashCategory: "managed_error",
  });
  assert.equal(u1, u2, "Unity grouping behavior must remain unchanged");

  // P1-8: App Hang classification (space-tolerant + mechanismType)
  assert.equal(
    shared.classifyCrashCategory({ engine: "godot", errorName: "App Hang", message: "App Hang detected", frames: [] }),
    "anr_freeze",
  );
  assert.equal(
    shared.classifyCrashCategory({ engine: "godot", errorName: "Unknown", message: "Main loop froze", frames: [], mechanismType: "AppHang" }),
    "anr_freeze",
  );

  // P1-8: debug_meta.images limit raised to 250
  const images260 = Array.from({ length: 260 }, (_, i) => ({
    type: "pe",
    debug_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    code_file: `mod_${i}.dll`,
  }));
  const normImages = envMod.normalizeSentryEventPayload({
    message: "many modules",
    debug_meta: { images: images260 },
  });
  assert.equal(normImages.debugMetaImages.length, 250);

  // P0-1 Review #5: Crashpad multipart pre-read size cap (1 MiB -> 413 EVENT_TOO_LARGE)
  const oversizeStr = "x".repeat(1024 * 1024 + 64);
  const oversizeCases = [
    ["sentry_blob", (f) => f.append("sentry", new Blob([oversizeStr], { type: "application/json" }), "sentry")],
    ["sentry_text", (f) => f.append("sentry", oversizeStr)],
    ["__sentry-event", (f) => f.append("__sentry-event", new Blob([oversizeStr], { type: "application/json" }), "__sentry-event")],
    ["__sentry-breadcrumb1", (f) => f.append("__sentry-breadcrumb1", new Blob([oversizeStr], { type: "application/json" }), "__sentry-breadcrumb1")],
    ["__sentry-breadcrumb2", (f) => f.append("__sentry-breadcrumb2", new Blob([oversizeStr], { type: "application/json" }), "__sentry-breadcrumb2")],
    ["sentry[extra][huge]", (f) => f.append("sentry[extra][huge]", oversizeStr)],
  ];
  for (const [label, appendOversize] of oversizeCases) {
    const form = new FormData();
    appendOversize(form);
    form.append(
      "upload_file_minidump",
      new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("CRASH_CAP", "utf8")])], { type: "application/octet-stream" }),
      "crash.dmp",
    );
    const mp = await buildMultipartRequestInit(form);
    await assert.rejects(
      () => envMod.parseCrashpadMinidumpRequestToEnvelope(new Uint8Array(mp.body), mp.contentType),
      (err) => err?.status === 413 && err?.code === "EVENT_TOO_LARGE",
      `${label} > 1 MiB must be rejected with 413 EVENT_TOO_LARGE`,
    );
  }
});

test("Wave 1 Unit: P1-9 QUEUE_MAX_RETRIES=1 & P0-4 AI toggle + no neuron refund on safety filter / bad JSON", async () => {
  const { handleIngestQueueBatch, storeErrorEvent, updateProjectSettings } = await importTs("worker/core/sentry-store.ts");
  const { enrichIssueWithWorkersAi } = await importTs("worker/core/ai-explain.ts");

  const deletedKeys = [];
  const rawObjects = new Map([
    ["raw/p1/retry1.bin", Buffer.from('{"event_id":"11111111111141118111111111111111"}\n{"type":"event"}\n{}\n', "utf8")],
    ["raw/p1/retry2.bin", Buffer.from('{"event_id":"22222222222242228222222222222222"}\n{"type":"event"}\n{}\n', "utf8")],
  ]);
  const mockR2 = {
    async get(key) {
      const buf = rawObjects.get(key);
      if (!buf) return null;
      return {
        size: buf.byteLength,
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      };
    },
    async delete(key) {
      deletedKeys.push(key);
      rawObjects.delete(key);
    },
  };
  const failingDb = {
    prepare() {
      return {
        bind() {
          return {
            async first() { throw new Error("D1 unavailable"); },
            async run() { throw new Error("D1 unavailable"); },
          };
        },
      };
    },
  };

  let retried = 0;
  await handleIngestQueueBatch(
    {
      messages: [
        {
          body: { kind: "sentry_envelope", projectId: PROJECT_ID, circleId: CIRCLE_ID, rawKey: "raw/p1/retry1.bin", eventId: "e1", receivedAt: Date.now(), contentType: "application/x-sentry-envelope" },
          attempts: 1,
          ack: () => {},
          retry: () => { retried += 1; },
        },
        {
          body: { kind: "sentry_envelope", projectId: PROJECT_ID, circleId: CIRCLE_ID, rawKey: "raw/p1/retry2.bin", eventId: "e2", receivedAt: Date.now(), contentType: "application/x-sentry-envelope" },
          attempts: 2,
          ack: () => {},
          retry: () => { retried += 1; },
        },
      ],
    },
    { CLIP_INGEST_RAW: mockR2, DB: failingDb, TOKEN_ENCRYPTION_KEY, APP_ORIGIN: "https://clip.releasekit.example.com" },
    { waitUntil: () => {} },
  );
  assert.equal(retried, 2);
  assert.deepEqual(deletedKeys, ["raw/p1/retry2.bin"], "attempts=1 keeps rawKey; attempts=2 (QUEUE_MAX_RETRIES=1 final retry) deletes rawKey");

  // Verify AI neuron budget is NEVER refunded after env.AI.run() safety refusal / invalid JSON
  let releasedCalled = false;
  let chargedUnits = 0;
  const budgetDb = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("INSERT INTO resource_daily_budgets")) {
                chargedUnits += Number(args[2] ?? 0);
                return { used_units: chargedUnits };
              }
              return null;
            },
            async run() {
              if (sql.includes("UPDATE resource_daily_budgets")) releasedCalled = true;
              return { success: true };
            },
          };
        },
      };
    },
  };
  await enrichIssueWithWorkersAi(
    {
      DB: budgetDb,
      AI_EXPLAIN_ENABLED: "true",
      AI: {
        run: async () => ({ response: "Safety filter blocked output" }),
      },
    },
    {
      issueId: "11111111-1111-4111-8111-111111111111",
      projectId: PROJECT_ID,
      engine: "godot",
      errorName: "Error",
      message: "bad output test",
      culprit: "main.gd",
      context: {},
      frames: [],
      breadcrumbs: [],
    },
  );
  assert.equal(chargedUnits, 84, "Both project (42) and global (42) neurons must remain charged");
  assert.equal(releasedCalled, false, "Neurons must NOT be refunded after env.AI.run()");

  assert.equal(typeof storeErrorEvent, "function");
  assert.equal(typeof updateProjectSettings, "function");
});

test("Wave 1 Integration (Miniflare): P0-1 /minidump, P0-3 merge & staging, P0-4 AI toggle, P1-7 rate limits & queue sub-cap, P1-9 Cron cleanup", { timeout: 180000 }, async () => {
  const migrationsDir = resolve(repo, "database/migrations");
  const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const migrationMap = new Map(
    await Promise.all(migrationFiles.map(async (f) => [f, await readFile(resolve(migrationsDir, f), "utf8")])),
  );

  const mockSym = await startWave1MockSymbolicator();
  let mf = null;
  try {
    mf = clipRuntime({
      host: "127.0.0.1",
      port: 0,
      workers: [
        {
          name: "releasekit-clip",
          modulesRoot: resolve(repo, "dist/clip_arito"),
          modules: collectEsModules(resolve(repo, "dist/clip_arito"), resolve(repo, "dist/clip_arito/index.js")),
          compatibilityDate: "2026-08-08",
          compatibilityFlags: ["nodejs_compat"],
          assets: {
            directory: resolve(repo, "dist/client"),
            binding: "ASSETS",
            routerConfig: { has_user_worker: true },
            assetConfig: { not_found_handling: "single-page-application" },
          },
          d1Databases: { DB: "clip-wave1-db" },
          r2Buckets: {
            CLIP_INGEST_RAW: "clip-wave1-raw",
            CLIP_EVENTS: "clip-wave1-events",
            CLIP_SYMBOLS: "clip-wave1-symbols",
          },
          ratelimits: {
            SSO_IP_LIMITER: { namespace_id: "4001", simple: { limit: 1000, period: 60 } },
            SSO_TOTAL_LIMITER: { namespace_id: "4002", simple: { limit: 1000, period: 60 } },
            INGEST_IP_LIMITER: { namespace_id: "4003", simple: { limit: 1000, period: 60 } },
            INGEST_CONNECTOR_LIMITER: { namespace_id: "4004", simple: { limit: 1000, period: 60 } },
            INGEST_GLOBAL_LIMITER: { namespace_id: "4005", simple: { limit: 1000, period: 60 } },
            INGEST_SESSION_LIMITER: { namespace_id: "4006", simple: { limit: 2, period: 60 } },
          },
          bindings: {
            APP_ORIGIN: "https://clip.releasekit.example.com",
            ACCOUNT_ORIGIN: "https://account.releasekit.example.com",
            SSO_CLIENT_ID: "clip",
            SESSION_TTL_DAYS: "30",
            TOKEN_ENCRYPTION_KEY,
            SERVICE_EMERGENCY_STOP: "false",
            SYMBOLICATOR_URL: mockSym.url,
          },
        },
      ],
    });

    const mfUrl = await mf.ready;
    const accountOrigin = await seedAccount(mf, SESSION_TOKEN, [PROJECT_ID, PROJECT_B_ID]);
    const base = `http://localhost:${mfUrl.port}`;
    const db = await mf.getD1Database("DB");
    const r2Raw = await mf.getR2Bucket("CLIP_INGEST_RAW");
    const r2Events = await mf.getR2Bucket("CLIP_EVENTS");
    const r2Symbols = await mf.getR2Bucket("CLIP_SYMBOLS");

    for (const file of migrationFiles.filter((f) => f < "0008_")) {
      await runMigrationSql(db, migrationMap.get(file));
    }
    const nowMs = Date.now();
    await db.prepare(
      "INSERT INTO project_settings (project_id, circle_id, enabled, ingest_token_enc, ingest_token_digest, ingest_token_hint, token_rotated_at, created_at, updated_at) VALUES (?, ?, 1, 'e', 'd', '0000', ?, ?, ?)",
    ).bind(PROJECT_B_ID, CIRCLE_ID, nowMs, nowMs, nowMs).run();

    await runMigrationSql(db, migrationMap.get("0008_project_ai_explain_toggle.sql"));
    const migratedAiSetting = await db.prepare(
      "SELECT ai_explain_enabled FROM project_settings WHERE project_id = ?",
    ).bind(PROJECT_B_ID).first();
    assert.equal(migratedAiSetting.ai_explain_enabled, 1);
    for (const file of migrationFiles.filter((f) => f > "0008_project_ai_explain_toggle.sql")) {
      await runMigrationSql(db, migrationMap.get(file));
    }

    const authHeaders = { Cookie: `__Host-account_session=${SESSION_TOKEN}`, Origin: accountOrigin };
    const dsnRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/dsn`, { headers: authHeaders });
    const publicKey = new URL((await dsnRes.json()).data.dsn).username;
    const dsnBRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_B_ID}/dsn`, { headers: authHeaders });
    const publicKeyB = new URL((await dsnBRes.json()).data.dsn).username;

    // P0-1: Crashpad /api/:projectId/minidump/ with gzip, sentry_key query, MessagePack __sentry-event & __sentry-breadcrumb1/2, plus PII attachment
    const mdmpEventId1 = "11111111222243338444555555555551";
    const form1 = new FormData();
    form1.append(
      "upload_file_minidump",
      new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("CRASH_ALPHA", "utf8")])], { type: "application/octet-stream" }),
      "crash.dmp",
    );
    form1.append(
      "__sentry-event",
      new Blob([encodeMsgpack({
        event_id: mdmpEventId1,
        release: "0.1.3",
        environment: "production",
        user: { id: "player-a" },
        tags: { stage: "boss" },
        contexts: { godot_engine: { version: "4.3.0.1" } },
      })], { type: "application/x-msgpack" }),
      "__sentry-event",
    );
    const bcStream1 = Buffer.concat([
      encodeMsgpack({ timestamp: 1700000001, category: "scene", message: "Entered forest" }),
      encodeMsgpack({ timestamp: 1700000002, category: "combat", message: "Boss spawned" }),
    ]);
    form1.append("__sentry-breadcrumb1", new Blob([bcStream1], { type: "application/octet-stream" }), "__sentry-breadcrumb1");
    form1.append(
      "__sentry-breadcrumb2",
      new Blob([JSON.stringify([{ timestamp: 1700000003, category: "ui", message: "Opened menu" }])], { type: "application/json" }),
      "__sentry-breadcrumb2",
    );
    form1.append(
      "game.log",
      new Blob(["SteamID=76561198012345678 Authorization: Bearer secretjwt12345678\n"], { type: "text/plain" }),
      "game.log",
    );
    const mp1 = await buildMultipartRequestInit(form1);
    const mdRes1 = await fetch(`${base}/api/${PROJECT_ID}/minidump/?sentry_key=${publicKey}`, {
      method: "POST",
      headers: { "Content-Type": mp1.contentType, "Content-Encoding": "gzip" },
      body: gzipSync(mp1.body),
    });
    assert.equal(mdRes1.status, 200);
    assert.equal((await mdRes1.json()).id, mdmpEventId1);

    // Invalid minidump (missing MDMP header) -> 400
    const badForm = new FormData();
    badForm.append("upload_file_minidump", new Blob([Buffer.from("NOT_MDMP")], { type: "application/octet-stream" }), "bad.dmp");
    const badMp = await buildMultipartRequestInit(badForm);
    const badMdRes = await fetch(`${base}/api/${PROJECT_ID}/minidump?sentry_key=${publicKey}`, {
      method: "POST",
      headers: { "Content-Type": badMp.contentType },
      body: badMp.body,
    });
    assert.equal(badMdRes.status, 400);

    // P0-3(a): Send second CRASH_ALPHA minidump (different user, same release) -> MUST NOT skip container and MUST merge into Issue A
    const mdmpEventId2 = "11111111222243338444555555555552";
    const form2 = new FormData();
    form2.append(
      "upload_file_minidump",
      new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("CRASH_ALPHA", "utf8")])], { type: "application/octet-stream" }),
      "crash.dmp",
    );
    form2.append(
      "__sentry-event",
      new Blob([JSON.stringify({
        event_id: mdmpEventId2,
        release: "0.1.3",
        environment: "production",
        user: { id: "player-b" },
        contexts: { godot_engine: { version: "4.3.0.1" } },
      })], { type: "application/json" }),
      "__sentry-event",
    );
    const mp2 = await buildMultipartRequestInit(form2);
    const mdRes2 = await fetch(`${base}/api/${PROJECT_ID}/minidump/`, {
      method: "POST",
      headers: { "Content-Type": mp2.contentType, "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
      body: mp2.body,
    });
    assert.equal(mdRes2.status, 200);

    // P0-3(a): Send CRASH_BETA minidump on same release -> MUST NOT skip container due to cache, MUST create separate Issue B
    const mdmpEventId3 = "11111111222243338444555555555553";
    const form3 = new FormData();
    form3.append(
      "upload_file_minidump",
      new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("CRASH_BETA", "utf8")])], { type: "application/octet-stream" }),
      "crash.dmp",
    );
    form3.append(
      "__sentry-event",
      new Blob([JSON.stringify({
        event_id: mdmpEventId3,
        release: "0.1.3",
        environment: "production",
        user: { id: "player-c" },
        contexts: { godot_engine: { version: "4.3.0.1" } },
      })], { type: "application/json" }),
      "__sentry-event",
    );
    const mp3 = await buildMultipartRequestInit(form3);
    const mdRes3 = await fetch(`${base}/api/${PROJECT_ID}/minidump/`, {
      method: "POST",
      headers: { "Content-Type": mp3.contentType, "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
      body: mp3.body,
    });
    assert.equal(mdRes3.status, 200);
    assert.equal(mockSym.state.calls.length, 3, "Every minidump must run Symbolicator instead of cache-skipping");

    const issuesAfterMerge = (await (await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues?status=all`, { headers: authHeaders })).json()).data.items;
    assert.equal(issuesAfterMerge.length, 2, "Placeholder issue from CRASH_ALPHA #2 must merge and be deleted, leaving 2 issues (ALPHA + BETA)");
    const alphaIssue = issuesAfterMerge.find((i) => i.culprit.includes("pipeline.cpp"));
    assert.ok(alphaIssue);
    assert.equal(alphaIssue.occurrenceCount, 2);
    assert.equal(alphaIssue.eventCount, 2);
    assert.equal(alphaIssue.affectedUsersCount, 2);
    assert.equal(alphaIssue.engine, "godot");

    // Verify P0-1 merged breadcrumbs & scrubbed attachment
    const alphaDetail = (await (await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues/${alphaIssue.id}`, { headers: authHeaders })).json()).data;
    const ev1 = alphaDetail.events.find((e) => e.id !== alphaDetail.events[0].id) ?? alphaDetail.events[0];
    const attCheckRes = await fetch(
      `${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/events/${ev1.id}/attachments/game.log/preview`,
      { headers: authHeaders },
    );
    if (attCheckRes.status === 200) {
      const attJson = (await attCheckRes.json()).data;
      assert.ok(!attJson.content.includes("76561198012345678"));
      assert.ok(!attJson.content.includes("secretjwt12345678"));
    }
    assert.ok(alphaDetail.events.some((e) => e.breadcrumbs.length >= 3));

    // P0-3(b): Transient 503 with retainRawMinidump=false MUST stage minidump in CLIP_INGEST_RAW and allow resymbolicate + immediate purge
    mockSym.state.transient503 = true;
    const mdmpTransientId = "11111111222243338444555555555554";
    const form4 = new FormData();
    form4.append(
      "upload_file_minidump",
      new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("CRASH_TRANSIENT_GAMMA", "utf8")])], { type: "application/octet-stream" }),
      "crash.dmp",
    );
    form4.append(
      "__sentry-event",
      new Blob([JSON.stringify({ event_id: mdmpTransientId, release: "0.1.3", contexts: { godot_engine: { version: "4.3.0.1" } } })], { type: "application/json" }),
      "__sentry-event",
    );
    const mp4 = await buildMultipartRequestInit(form4);
    assert.equal((await fetch(`${base}/api/${PROJECT_ID}/minidump/?sentry_key=${publicKey}`, {
      method: "POST",
      headers: { "Content-Type": mp4.contentType },
      body: mp4.body,
    })).status, 200);

    const stagedEv = await db.prepare(
      "SELECT id, issue_id, symbolication_status, r2_minidump_key FROM error_events WHERE external_id = ?",
    ).bind(mdmpTransientId).first();
    assert.equal(stagedEv.symbolication_status, "pending");
    assert.ok(stagedEv.r2_minidump_key && stagedEv.r2_minidump_key.startsWith(`minidumps/${PROJECT_ID}/`), "Pending minidump must be temporarily staged");
    assert.ok((await r2Raw.list({ prefix: "minidumps/" })).objects.some((o) => o.key === stagedEv.r2_minidump_key));

    mockSym.state.transient503 = false;
    const resymRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues/${stagedEv.issue_id}/resymbolicate`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(resymRes.status, 200);
    const resymJson = (await resymRes.json()).data;
    assert.equal(resymJson.symbolicationStatus, "symbolized");
    assert.equal(resymJson.issueId, alphaIssue.id, "Resymbolicated crash matching Alpha fingerprint must merge into Alpha issue");
    const afterPurgeEv = await db.prepare(
      "SELECT r2_minidump_key, r2_minidump_bytes FROM error_events WHERE id = ?",
    ).bind(stagedEv.id).first();
    assert.equal(afterPurgeEv.r2_minidump_key, null, "Staged minidump must be purged immediately after successful resymbolication");
    assert.equal(afterPurgeEv.r2_minidump_bytes, 0);
    assert.equal((await r2Raw.list({ prefix: "minidumps/" })).objects.length, 0);

    // P0-3(b): Container budget exhausted (!budgetAllowed) with retainRawMinidump=false MUST stage minidump
    const todayKey = new Date().toISOString().slice(0, 10);
    await db.prepare(
      `INSERT INTO resource_daily_budgets (day, metric, used_units)
       VALUES (?, ?, 720)
       ON CONFLICT(day, metric) DO UPDATE SET used_units = 720`,
    ).bind(todayKey, `container_gib_s:${PROJECT_B_ID}`).run();
    const mdmpBudgetId = "11111111222243338444555555555555";
    const formBudget = new FormData();
    formBudget.append(
      "upload_file_minidump",
      new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("CRASH_BUDGET_OVER", "utf8")])], { type: "application/octet-stream" }),
      "crash.dmp",
    );
    formBudget.append(
      "__sentry-event",
      new Blob([JSON.stringify({ event_id: mdmpBudgetId, release: "0.1.3" })], { type: "application/json" }),
      "__sentry-event",
    );
    const mpBudget = await buildMultipartRequestInit(formBudget);
    assert.equal((await fetch(`${base}/api/${PROJECT_B_ID}/minidump/?sentry_key=${publicKeyB}`, {
      method: "POST",
      headers: { "Content-Type": mpBudget.contentType },
      body: mpBudget.body,
    })).status, 200);
    const budgetStagedEv = await db.prepare(
      "SELECT symbolication_status, r2_minidump_key FROM error_events WHERE external_id = ?",
    ).bind(mdmpBudgetId).first();
    assert.equal(budgetStagedEv.symbolication_status, "pending");
    assert.ok(budgetStagedEv.r2_minidump_key?.startsWith(`minidumps/${PROJECT_B_ID}/`), "Budget-skipped minidump must be staged for later resymbolication");
    assert.ok((await r2Raw.list({ prefix: `minidumps/${PROJECT_B_ID}/` })).objects.length === 1);

    // P0-4: Per-project aiExplainEnabled toggle HTTP + MCP + 0 AI calls when OFF
    const patchAiOff = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/setup`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ aiExplainEnabled: false }),
    });
    assert.equal(patchAiOff.status, 200);
    assert.equal((await patchAiOff.json()).data.aiExplainEnabled, false);

    const { CLIP_HUB: clipHub } = await mf.getBindings("releasekit-account");
    const hubAuth = {
      account: { id: USER_ID, email: "creator@example.com", displayName: "Wave1 Creator", avatarUrl: null, theme: "dark" },
      circles: [{
        id: CIRCLE_ID,
        name: "テストサークル",
        role: "owner",
        permissions: ["clip.view", "clip.manage"],
        works: [{ id: PROJECT_ID, name: "os-kotone" }, { id: PROJECT_B_ID, name: "other-game" }],
      }],
    };
    const mcpToggleRes = await clipHub.fetch("https://clip.internal/tools/call", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        authorization: hubAuth,
        name: "update_project_settings",
        input: { circleId: CIRCLE_ID, projectId: PROJECT_ID, aiExplainEnabled: false },
      }),
    });
    assert.equal(mcpToggleRes.status, 200);
    assert.equal((await mcpToggleRes.json()).data.aiExplainEnabled, false);

    const storeMod = await importTs("worker/core/sentry-store.ts");
    let aiCallCount = 0;
    const aiMockEnv = {
      DB: db,
      CLIP_INGEST_RAW: r2Raw,
      CLIP_EVENTS: r2Events,
      CLIP_SYMBOLS: r2Symbols,
      TOKEN_ENCRYPTION_KEY,
      AI_EXPLAIN_ENABLED: "true",
      AI: {
        run: async () => {
          aiCallCount += 1;
          return { response: JSON.stringify({ plainTitle: "進行不能エラーが発生しました", plainSummary: "設定を確認してください。" }) };
        },
      },
    };
    const waitList = [];
    for (let k = 0; k < 2; k += 1) {
      await storeMod.storeErrorEvent(
        aiMockEnv,
        { circleId: CIRCLE_ID, projectId: PROJECT_ID },
        { engine: "godot", error: { name: "GDScriptError", message: "ai off error" } },
        (p) => waitList.push(p),
      );
    }
    await Promise.all(waitList);
    assert.equal(aiCallCount, 0, "Workers AI must never be invoked when project aiExplainEnabled=false");

    // P1-7: Session limiter (3600:session) isolated from INGEST_CONNECTOR_LIMITER
    const sessEnvBytes = buildBinaryEnvelope({ dsn: `https://${publicKey}@clip.releasekit.example.com/${PROJECT_ID}` }, [
      { header: { type: "session" }, payload: { init: true, status: "ok", attrs: { release: "0.1.3", environment: "production" } } },
    ]);
    for (let i = 0; i < 2; i += 1) {
      assert.equal(
        (await fetch(`${base}/api/${PROJECT_ID}/envelope/?sentry_key=${publicKey}`, {
          method: "POST",
          headers: { "Content-Type": "application/x-sentry-envelope" },
          body: sessEnvBytes,
        })).status,
        200,
      );
    }
    const sess429 = await fetch(`${base}/api/${PROJECT_ID}/envelope/?sentry_key=${publicKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: sessEnvBytes,
    });
    assert.equal(sess429.status, 429);
    assert.equal(sess429.headers.get("X-Sentry-Rate-Limits"), "3600:session");

    const errAfterSessionFlood = await fetch(`${base}/api/${PROJECT_ID}/envelope/?sentry_key=${publicKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: buildBinaryEnvelope({ event_id: "e0e0e0e0e0e040008000000000000001" }, [
        { header: { type: "event" }, payload: { event_id: "e0e0e0e0e0e040008000000000000001", message: "error passes after session flood" } },
      ]),
    });
    assert.equal(errAfterSessionFlood.status, 200, "Error envelopes must remain unblocked when session limiter trips");

    // P1-7: Per-project queue_msgs sub-cap protects PROJECT_B from PROJECT_A heavy flood
    const budgetMod = await importTs("worker/core/budget-governor.ts");
    budgetMod.resetBudgetGovernorCachesForTests();
    const queuePutEnv = {
      DB: db,
      CLIP_INGEST_RAW: r2Raw,
      CLIP_INGEST_QUEUE: { async send() {} },
      CLIP_DAILY_QUEUE_LIMIT: "10",
      CLIP_PROJECT_DAILY_QUEUE_LIMIT: "2",
    };
    const heavyBytes = buildBinaryEnvelope({ event_id: "f0f0f0f0f0f040008000000000000001" }, [
      { header: { type: "event" }, payload: { event_id: "f0f0f0f0f0f040008000000000000001", message: "heavy" } },
      { header: { type: "attachment", filename: "a.txt", content_type: "text/plain" }, payload: "hi" },
    ]);
    await storeMod.enqueueOrProcessSentryPayload(queuePutEnv, { circleId: CIRCLE_ID, projectId: PROJECT_ID }, "sentry_envelope", heavyBytes, { contentType: "application/x-sentry-envelope" });
    await storeMod.enqueueOrProcessSentryPayload(queuePutEnv, { circleId: CIRCLE_ID, projectId: PROJECT_ID }, "sentry_envelope", heavyBytes, { contentType: "application/x-sentry-envelope" });
    await assert.rejects(
      () => storeMod.enqueueOrProcessSentryPayload(queuePutEnv, { circleId: CIRCLE_ID, projectId: PROJECT_ID }, "sentry_envelope", heavyBytes, { contentType: "application/x-sentry-envelope" }),
      (err) => err.status === 429,
      "Project A 3rd queued payload must hit per-project queue sub-cap (2)",
    );
    const projBQueued = await storeMod.enqueueOrProcessSentryPayload(
      queuePutEnv,
      { circleId: CIRCLE_ID, projectId: PROJECT_B_ID },
      "sentry_envelope",
      heavyBytes,
      { contentType: "application/x-sentry-envelope" },
    );
    assert.equal(projBQueued.queued, true, "Project B must keep its own queue quota");

    // P1-7: Check tiered X-Sentry-Rate-Limits on connector (60:default) vs global (300:default)
    const browserMod = await importTs("worker/routes/browser.ts");
    const appFetch = browserMod.domainBrowser;
    const makeEnvWithLimiter = (overrides) => ({
      DB: db,
      TOKEN_ENCRYPTION_KEY,
      APP_ORIGIN: "https://clip.releasekit.example.com",
      ACCOUNT_ORIGIN: "https://account.releasekit.example.com",
      SSO_CLIENT_ID: "clip",
      SSO_IP_LIMITER: { limit: async () => ({ success: true }) },
      SSO_TOTAL_LIMITER: { limit: async () => ({ success: true }) },
      INGEST_IP_LIMITER: { limit: async () => ({ success: true }) },
      INGEST_CONNECTOR_LIMITER: { limit: async () => ({ success: true }) },
      INGEST_GLOBAL_LIMITER: { limit: async () => ({ success: true }) },
      INGEST_SESSION_LIMITER: { limit: async () => ({ success: true }) },
      ...overrides,
    });
    const connector429 = await appFetch.fetch(
      new Request(`https://clip.releasekit.example.com/api/${PROJECT_ID}/envelope/?sentry_key=${publicKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: buildBinaryEnvelope({ event_id: "e0e0e0e0e0e040008000000000000002" }, [
          { header: { type: "event" }, payload: { event_id: "e0e0e0e0e0e040008000000000000002", message: "test" } },
        ]),
      }),
      makeEnvWithLimiter({ INGEST_CONNECTOR_LIMITER: { limit: async () => ({ success: false }) } }),
    );
    assert.equal(connector429.status, 429);
    assert.equal(connector429.headers.get("X-Sentry-Rate-Limits"), "60:default");

    const global429 = await appFetch.fetch(
      new Request(`https://clip.releasekit.example.com/api/${PROJECT_B_ID}/envelope/?sentry_key=${publicKeyB}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: sessEnvBytes,
      }),
      makeEnvWithLimiter({ INGEST_GLOBAL_LIMITER: { limit: async () => ({ success: false }) } }),
    );
    assert.equal(global429.status, 429);
    assert.equal(global429.headers.get("X-Sentry-Rate-Limits"), "300:default");

    // P1-9: Cron pruneExpiredIngestRawObjects deletes >24h raw/ & >14d minidumps/ and reconciles r2_storage_usage('ingest_raw')
    const cleanupMod = await importTs("worker/core/scheduled-cleanup.ts");
    const mockRawStore = new Map([
      [`raw/${PROJECT_ID}/old.bin`, { bytes: 1000, uploaded: new Date(nowMs - 26 * 3_600_000) }],
      [`raw/${PROJECT_ID}/fresh.bin`, { bytes: 400, uploaded: new Date(nowMs - 2 * 3_600_000) }],
      [`minidumps/${PROJECT_ID}/old.dmp`, { bytes: 2000, uploaded: new Date(nowMs - 15 * 86_400_000) }],
      [`minidumps/${PROJECT_ID}/fresh.dmp`, { bytes: 600, uploaded: new Date(nowMs - 2 * 86_400_000) }],
    ]);
    const oldMdKey = `minidumps/${PROJECT_ID}/old.dmp`;
    await db.prepare(
      `INSERT INTO error_events (
        id, issue_id, circle_id, project_id, external_id, external_revision,
        engine, engine_version, error_name, message, stack, frames_json,
        game_version, platform, user_agent, engine_context_json, breadcrumbs_json,
        occurrences, reporter_hash, occurred_at, received_at, r2_minidump_key, r2_minidump_bytes
      ) VALUES (?, ?, ?, ?, 'old-md-ext-id', 1, 'godot', '', 'Crash', 'old', '', '[]', '0.1', 'Windows', '', '{}', '[]', 1, 'rh', ?, ?, ?, 2000)`,
    ).bind("99999999-9999-4999-8999-999999999999", alphaIssue.id, CIRCLE_ID, PROJECT_ID, nowMs, nowMs, oldMdKey).run();

    const mockIngestBucket = {
      async list({ prefix }) {
        return {
          truncated: false,
          objects: [...mockRawStore.entries()]
            .filter(([k]) => k.startsWith(prefix))
            .map(([key, v]) => ({ key, size: v.bytes, uploaded: v.uploaded })),
        };
      },
      async delete(keys) {
        for (const k of Array.isArray(keys) ? keys : [keys]) mockRawStore.delete(k);
      },
    };
    await cleanupMod.runScheduledCleanup(
      { DB: db, CLIP_INGEST_RAW: mockIngestBucket, CLIP_EVENTS: r2Events, CLIP_SYMBOLS: r2Symbols },
      new Date("2026-12-03T00:05:00Z").getTime(),
    );
    assert.equal(mockRawStore.has(`raw/${PROJECT_ID}/old.bin`), false);
    assert.equal(mockRawStore.has(`minidumps/${PROJECT_ID}/old.dmp`), false);
    assert.equal(mockRawStore.has(`raw/${PROJECT_ID}/fresh.bin`), true);
    assert.equal(mockRawStore.has(`minidumps/${PROJECT_ID}/fresh.dmp`), true);
    const clearedEv = await db.prepare("SELECT r2_minidump_key, r2_minidump_bytes FROM error_events WHERE id = ?")
      .bind("99999999-9999-4999-8999-999999999999").first();
    assert.equal(clearedEv.r2_minidump_key, null);
    assert.equal(clearedEv.r2_minidump_bytes, 0);
    const usageRow = await db.prepare("SELECT total_bytes FROM r2_storage_usage WHERE bucket = 'ingest_raw'").first();
    assert.equal(usageRow.total_bytes, 1000, "r2_storage_usage('ingest_raw') should reconcile to exact remaining bytes (400 + 600)");

    // Review #1: Partial merge decrements placeholder issue_hourly_buckets so later whole merge never double-counts
    await db.prepare("DELETE FROM resource_daily_budgets WHERE metric = ?").bind(`container_gib_s:${PROJECT_B_ID}`).run();
    budgetMod.resetBudgetGovernorCachesForTests();
    mockSym.state.transient503 = false;

    const fixedHour = Math.floor((nowMs - 7_200_000) / 3_600_000) * 3_600_000;
    const ownerExtId = "11111111222243338444555555555561";
    const ownerForm = new FormData();
    ownerForm.append(
      "upload_file_minidump",
      new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("CRASH_ALPHA_OWNER", "utf8")])], { type: "application/octet-stream" }),
      "crash.dmp",
    );
    ownerForm.append(
      "__sentry-event",
      new Blob([JSON.stringify({
        event_id: ownerExtId,
        timestamp: (fixedHour + 1000) / 1000,
        release: "0.1.3",
        user: { id: "owner-u" },
        contexts: { godot_engine: { version: "4.3.0.1" } },
      })], { type: "application/json" }),
      "__sentry-event",
    );
    const mpOwner = await buildMultipartRequestInit(ownerForm);
    assert.equal((await fetch(`${base}/api/${PROJECT_B_ID}/minidump/?sentry_key=${publicKeyB}`, {
      method: "POST",
      headers: { "Content-Type": mpOwner.contentType },
      body: mpOwner.body,
    })).status, 200);
    const ownerEvRow = await db.prepare("SELECT issue_id FROM error_events WHERE external_id = ?").bind(ownerExtId).first();
    const ownerIssueId = ownerEvRow.issue_id;

    mockSym.state.transient503 = true;
    const phIds = ["11111111222243338444555555555562", "11111111222243338444555555555563"];
    for (let idx = 0; idx < phIds.length; idx += 1) {
      const f = new FormData();
      f.append(
        "upload_file_minidump",
        new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from(`CRASH_ALPHA_PH${idx + 1}`, "utf8")])], { type: "application/octet-stream" }),
        "crash.dmp",
      );
      f.append(
        "__sentry-event",
        new Blob([JSON.stringify({
          event_id: phIds[idx],
          timestamp: (fixedHour + (idx + 2) * 1000) / 1000,
          release: "0.1.3",
          message: "shared_bucket_placeholder",
          user: { id: `bucket-u${idx + 1}` },
          contexts: { godot_engine: { version: "4.3.0.1" } },
        })], { type: "application/json" }),
        "__sentry-event",
      );
      const mp = await buildMultipartRequestInit(f);
      assert.equal((await fetch(`${base}/api/${PROJECT_B_ID}/minidump/?sentry_key=${publicKeyB}`, {
        method: "POST",
        headers: { "Content-Type": mp.contentType },
        body: mp.body,
      })).status, 200);
    }
    const phEvRows = (await db.prepare(
      "SELECT id, issue_id, engine, error_name, message, r2_minidump_key, r2_event_key FROM error_events WHERE external_id IN (?, ?) ORDER BY external_id ASC",
    ).bind(phIds[0], phIds[1]).all()).results;
    assert.equal(phEvRows.length, 2);
    // Bug B fix: pending minidumps are isolated per-event so placeholders never collide or mutate unrelated issues
    const phIssueId0 = phEvRows[0].issue_id;
    const phIssueId1 = phEvRows[1].issue_id;
    assert.notEqual(phIssueId0, phIssueId1, "Each pending minidump must get an isolated placeholder issue");
    assert.notEqual(phIssueId0, ownerIssueId);
    assert.notEqual(phIssueId1, ownerIssueId);
    const phBucket0 = await db.prepare(
      "SELECT occurrence_count FROM issue_hourly_buckets WHERE issue_id = ? AND bucket_hour = ?",
    ).bind(phIssueId0, fixedHour).first();
    const phBucket1 = await db.prepare(
      "SELECT occurrence_count FROM issue_hourly_buckets WHERE issue_id = ? AND bucket_hour = ?",
    ).bind(phIssueId1, fixedHour).first();
    assert.equal(phBucket0.occurrence_count, 1);
    assert.equal(phBucket1.occurrence_count, 1);

    mockSym.state.transient503 = false;
    const symbolicatorMod = await importTs("worker/core/symbolicator.ts");
    const symEnv = {
      DB: db,
      TOKEN_ENCRYPTION_KEY,
      APP_ORIGIN: "https://clip.releasekit.example.com",
      CLIP_INGEST_RAW: r2Raw,
      CLIP_EVENTS: r2Events,
      CLIP_SYMBOLS: r2Symbols,
      SYMBOLICATOR_URL: mockSym.url,
    };

    const mergeRes0 = await symbolicatorMod.symbolicateEventWithContainer(
      symEnv,
      { circleId: CIRCLE_ID, projectId: PROJECT_B_ID },
      {
        issueId: phIssueId0,
        eventId: phEvRows[0].id,
        engine: phEvRows[0].engine,
        errorName: phEvRows[0].error_name,
        message: phEvRows[0].message,
        gameVersion: "0.1.3",
        context: {},
        hasMinidump: true,
        r2MinidumpKey: phEvRows[0].r2_minidump_key,
        r2EventKey: phEvRows[0].r2_event_key,
      },
    );
    assert.equal(mergeRes0.mergedIntoExisting, true);
    assert.equal(mergeRes0.resolvedIssueId, ownerIssueId);
    const ownerBucketMid = await db.prepare(
      "SELECT occurrence_count FROM issue_hourly_buckets WHERE issue_id = ? AND bucket_hour = ?",
    ).bind(ownerIssueId, fixedHour).first();
    assert.equal(ownerBucketMid.occurrence_count, 2);

    const mergeRes1 = await symbolicatorMod.symbolicateEventWithContainer(
      symEnv,
      { circleId: CIRCLE_ID, projectId: PROJECT_B_ID },
      {
        issueId: phIssueId1,
        eventId: phEvRows[1].id,
        engine: phEvRows[1].engine,
        errorName: phEvRows[1].error_name,
        message: phEvRows[1].message,
        gameVersion: "0.1.3",
        context: {},
        hasMinidump: true,
        r2MinidumpKey: phEvRows[1].r2_minidump_key,
        r2EventKey: phEvRows[1].r2_event_key,
      },
    );
    assert.equal(mergeRes1.mergedIntoExisting, true);
    assert.equal(mergeRes1.resolvedIssueId, ownerIssueId);
    const ownerBucketAfter = await db.prepare(
      "SELECT occurrence_count FROM issue_hourly_buckets WHERE issue_id = ? AND bucket_hour = ?",
    ).bind(ownerIssueId, fixedHour).first();
    assert.equal(ownerBucketAfter.occurrence_count, 3, "Owner hourly bucket must be 3 (not 4) after both merges");
    assert.equal(await db.prepare("SELECT id FROM error_issues WHERE id IN (?, ?)").bind(phIssueId0, phIssueId1).first(), null);
    assert.equal((await db.prepare("SELECT bucket_hour FROM issue_hourly_buckets WHERE issue_id IN (?, ?)").bind(phIssueId0, phIssueId1).all()).results.length, 0);

    // Review #2: UNIQUE(project_id, fingerprint) race fallback under max_concurrency=2 merges cleanly
    mockSym.state.transient503 = true;
    const raceIds = ["11111111222243338444555555555564", "11111111222243338444555555555565"];
    for (let idx = 0; idx < raceIds.length; idx += 1) {
      const f = new FormData();
      f.append(
        "upload_file_minidump",
        new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from(`CRASH_BETA_RACE_${idx}`, "utf8")])], { type: "application/octet-stream" }),
        "crash.dmp",
      );
      f.append(
        "__sentry-event",
        new Blob([JSON.stringify({
          event_id: raceIds[idx],
          timestamp: (fixedHour + (idx + 5) * 1000) / 1000,
          release: "0.1.3",
          message: `race_placeholder_${idx}`,
          user: { id: `race-u${idx}` },
          contexts: { godot_engine: { version: "4.3.0.1" } },
        })], { type: "application/json" }),
        "__sentry-event",
      );
      const mp = await buildMultipartRequestInit(f);
      assert.equal((await fetch(`${base}/api/${PROJECT_B_ID}/minidump/?sentry_key=${publicKeyB}`, {
        method: "POST",
        headers: { "Content-Type": mp.contentType },
        body: mp.body,
      })).status, 200);
    }
    const raceEvA = await db.prepare(
      "SELECT id, issue_id, engine, error_name, message, r2_minidump_key, r2_event_key FROM error_events WHERE external_id = ?",
    ).bind(raceIds[0]).first();
    const raceEvB = await db.prepare(
      "SELECT id, issue_id, engine, error_name, message, r2_minidump_key, r2_event_key FROM error_events WHERE external_id = ?",
    ).bind(raceIds[1]).first();
    assert.notEqual(raceEvA.issue_id, raceEvB.issue_id);

    mockSym.state.transient503 = false;
    await symbolicatorMod.symbolicateEventWithContainer(
      symEnv,
      { circleId: CIRCLE_ID, projectId: PROJECT_B_ID },
      {
        issueId: raceEvA.issue_id,
        eventId: raceEvA.id,
        engine: raceEvA.engine,
        errorName: raceEvA.error_name,
        message: raceEvA.message,
        gameVersion: "0.1.3",
        context: {},
        hasMinidump: true,
        r2MinidumpKey: raceEvA.r2_minidump_key,
        r2EventKey: raceEvA.r2_event_key,
      },
    );

    let simulatedNullCount = 0;
    const observedUniqueErrors = [];
    const raceDbProxy = {
      prepare(sql) {
        const realStmt = db.prepare(sql);
        if (!sql.includes("WHERE project_id = ? AND fingerprint = ? AND id <> ?")) {
          return realStmt;
        }
        return {
          bind(...args) {
            const bound = realStmt.bind(...args);
            return {
              async first() {
                if (simulatedNullCount === 0) {
                  simulatedNullCount += 1;
                  return null;
                }
                return bound.first();
              },
              all: () => bound.all(),
              run: () => bound.run(),
            };
          },
        };
      },
      async batch(stmts) {
        try {
          return await db.batch(stmts);
        } catch (err) {
          observedUniqueErrors.push(String(err));
          throw err;
        }
      },
    };
    const raceResB = await symbolicatorMod.symbolicateEventWithContainer(
      { ...symEnv, DB: raceDbProxy },
      { circleId: CIRCLE_ID, projectId: PROJECT_B_ID },
      {
        issueId: raceEvB.issue_id,
        eventId: raceEvB.id,
        engine: raceEvB.engine,
        errorName: raceEvB.error_name,
        message: raceEvB.message,
        gameVersion: "0.1.3",
        context: {},
        hasMinidump: true,
        r2MinidumpKey: raceEvB.r2_minidump_key,
        r2EventKey: raceEvB.r2_event_key,
      },
    );
    assert.equal(simulatedNullCount, 1);
    assert.equal(observedUniqueErrors.length, 1);
    assert.match(observedUniqueErrors[0], /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE/iu);
    assert.equal(raceResB.symbolicationStatus, "symbolized");
    assert.equal(raceResB.mergedIntoExisting, true);
    assert.equal(raceResB.resolvedIssueId, raceEvA.issue_id);
    const raceOwnerRow = await db.prepare(
      "SELECT occurrence_count, event_count, affected_users_count, status FROM error_issues WHERE id = ?",
    ).bind(raceEvA.issue_id).first();
    assert.equal(raceOwnerRow.occurrence_count, 2);
    assert.equal(raceOwnerRow.event_count, 2);
    assert.equal(raceOwnerRow.affected_users_count, 2);
    const raceEvBAfter = await db.prepare(
      "SELECT issue_id, symbolication_status FROM error_events WHERE id = ?",
    ).bind(raceEvB.id).first();
    assert.equal(raceEvBAfter.issue_id, raceEvA.issue_id);
    assert.equal(raceEvBAfter.symbolication_status, "symbolized");
    assert.equal(await db.prepare("SELECT id FROM error_issues WHERE id = ?").bind(raceEvB.issue_id).first(), null);

    // Review #5 HTTP route check: oversized sentry part returns 413 EVENT_TOO_LARGE
    const oversizeRouteForm = new FormData();
    oversizeRouteForm.append("sentry", "x".repeat(1024 * 1024 + 64));
    oversizeRouteForm.append(
      "upload_file_minidump",
      new Blob([Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("CRASH_HTTP_OVER", "utf8")])], { type: "application/octet-stream" }),
      "crash.dmp",
    );
    const mpHttpOver = await buildMultipartRequestInit(oversizeRouteForm);
    const httpOverRes = await fetch(`${base}/api/${PROJECT_ID}/minidump/?sentry_key=${publicKey}`, {
      method: "POST",
      headers: { "Content-Type": mpHttpOver.contentType },
      body: mpHttpOver.body,
    });
    assert.equal(httpOverRes.status, 413);
    assert.equal(httpOverRes.headers.get("X-Sentry-Error"), "EVENT_TOO_LARGE");
  } finally {
    if (mf) await mf.dispose();
    await mockSym.close();
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
