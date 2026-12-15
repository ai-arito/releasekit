import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { CIRCLE_ID, USER_ID, clipRuntime, seedAccount } from "./account-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const tmpDir = resolve(repo, "test-results/phase2-unit-bundles");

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
const SESSION_TOKEN = "phase2-session-token-value-1234567890";
const TOKEN_ENCRYPTION_KEY = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

function sha1Hex(buf) {
  return createHash("sha1").update(buf).digest("hex");
}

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
  });
  return import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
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

function parseMultipartSimple(bodyBuf, contentType) {
  const match = /boundary=([^;\s]+)/i.exec(contentType);
  if (!match) return {};
  const boundary = match[1].replace(/^"|"$/g, "");
  const parts = bodyBuf.toString("latin1").split(`--${boundary}`);
  const out = {};
  for (const rawPart of parts) {
    const idx = rawPart.indexOf("\r\n\r\n");
    if (idx === -1) continue;
    const headerStr = rawPart.slice(0, idx);
    const nameMatch = /name="([^"]+)"/.exec(headerStr);
    if (!nameMatch) continue;
    let bodyStr = rawPart.slice(idx + 4);
    if (bodyStr.endsWith("\r\n")) bodyStr = bodyStr.slice(0, -2);
    out[nameMatch[1]] = Buffer.from(bodyStr, "latin1");
  }
  return out;
}

async function startMockSymbolicator(getClipOrigin) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyBuf = Buffer.concat(chunks);
    const url = new URL(req.url, "http://127.0.0.1");

    if (url.pathname === "/healthcheck") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }

    if (url.pathname === "/minidump") {
      const parts = parseMultipartSimple(bodyBuf, req.headers["content-type"] || "");
      const hasLegacyRequestField = Boolean(parts.request);
      const sourcesList = parts.sources ? JSON.parse(parts.sources.toString("utf8")) : [];
      const minidumpBuf = parts.upload_file_minidump || Buffer.alloc(0);
      const minidumpText = minidumpBuf.toString("utf8");
      const clipSource = sourcesList.find((s) => s.id === "clip-project");
      const msSource = sourcesList.find((s) => s.id === "microsoft");

      const isMissingScenario = minidumpText.includes("SCENARIO_MISSING_SYM");
      const targetDebugId = isMissingScenario
        ? "deadbeef-1111-2222-3333-444455556666-1"
        : "aabbccdd-1111-2222-3333-444455556666-1";
      const norm = targetDebugId.toLowerCase().replaceAll("-", "");
      const nativePath = `${norm.slice(0, 2)}/${norm.slice(2)}/debuginfo`;

      let proxyStatus = 0;
      let proxyBody = "";
      if (clipSource) {
        const localBase = getClipOrigin();
        const remoteUrl = new URL(clipSource.url);
        const fetchUrl = `${localBase}${remoteUrl.pathname}${nativePath}`;
        const proxyRes = await fetch(fetchUrl, {
          headers: clipSource.headers || {},
        });
        proxyStatus = proxyRes.status;
        if (proxyRes.ok) proxyBody = await proxyRes.text();
      }

      requests.push({
        endpoint: "/minidump",
        hasLegacyRequestField,
        hasSourcesField: Boolean(parts.sources),
        hasMicrosoftSource: Boolean(msSource),
        hasClipSource: Boolean(clipSource),
        proxyStatus,
        targetDebugId,
      });

      const foundSymbol = proxyStatus === 200 && proxyBody.startsWith("MODULE ");

      const payload = foundSymbol
        ? {
            status: "completed",
            crash_reason: "EXCEPTION_ACCESS_VIOLATION_READ (reporter dev@example.com)",
            system_info: { os_name: "Windows", os_version: "10.0.22631", cpu_arch: "x86_64" },
            modules: [
              {
                type: "pe",
                debug_id: targetDebugId,
                code_file: "C:\\Game\\GameAssembly.dll",
                debug_file: "GameAssembly.pdb",
                image_addr: "0x7ff600000000",
                image_size: 4096000,
                debug_status: "found",
                arch: "x86_64",
              },
              {
                type: "pe",
                debug_id: "99999999-aaaa-bbbb-cccc-dddddddddddd-1",
                code_file: "C:\\Windows\\System32\\nvwgf2umx.dll",
                debug_file: "nvwgf2umx.pdb",
                image_addr: "0x7ff900000000",
                image_size: 2048000,
                debug_status: "found",
                arch: "x86_64",
              },
            ],
            stacktraces: [
              {
                thread_id: 4242,
                is_requesting: true,
                registers: { rip: "0x7ff61234abcd", rsp: "0x000000801234f000", rax: "0x0000000000000000" },
                frames: [
                  {
                    status: "symbolicated",
                    instruction_addr: "0x7ff61234abcd",
                    function: "Player_TakeDamage_m1234",
                    filename: "C:\\Build\\dev@example.com\\Il2CppOutput\\Assembly-CSharp.cpp",
                    lineno: 1420,
                    package: "GameAssembly.dll",
                    in_app: true,
                  },
                  {
                    status: "symbolicated",
                    instruction_addr: "0x7ff900112233",
                    function: "D3D12CreateDevice",
                    filename: "nvwgf2umx.dll",
                    package: "nvwgf2umx.dll",
                    in_app: false,
                  },
                  {
                    status: "symbolicated",
                    instruction_addr: "0x7ffa00001111",
                    function: "RtlUserThreadStart",
                    filename: "ntdll.dll",
                    package: "ntdll.dll",
                    in_app: false,
                  },
                ],
              },
              {
                thread_id: 4243,
                is_requesting: false,
                registers: { rip: "0x7ff899990001" },
                frames: [
                  {
                    status: "symbolicated",
                    instruction_addr: "0x7ff899990001",
                    function: "WorkerThreadLoop",
                    filename: "EngineMain.cpp",
                    lineno: 88,
                    package: "GameAssembly.dll",
                    in_app: true,
                  },
                ],
              },
            ],
          }
        : {
            status: "completed",
            crash_reason: "EXCEPTION_ACCESS_VIOLATION_READ",
            system_info: { os_name: "Windows", os_version: "10.0.22631", cpu_arch: "x86_64" },
            modules: [
              {
                type: "pe",
                debug_id: targetDebugId,
                code_file: "C:\\Game\\MissingMod.dll",
                debug_file: "MissingMod.pdb",
                image_addr: "0x7ff600000000",
                image_size: 1024000,
                debug_status: "missing",
                arch: "x86_64",
              },
            ],
            stacktraces: [
              {
                thread_id: 5001,
                is_requesting: true,
                registers: { rip: "0x7ff60000beef", rsp: "0x0000009000001000" },
                frames: [
                  {
                    status: "missing",
                    instruction_addr: "0x7ff60000beef",
                    package: "MissingMod.dll",
                    in_app: true,
                  },
                  {
                    status: "missing",
                    instruction_addr: "0x7ff60000aaaa",
                    package: "MissingMod.dll",
                    in_app: true,
                  },
                ],
              },
            ],
          };

      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
      return;
    }

    if (url.pathname === "/symbolicate") {
      const reqBody = JSON.parse(bodyBuf.toString("utf8"));
      const sentFrames = (reqBody.stacktraces || []).flatMap((st) => st.frames || []);
      if (sentFrames.length === 0 || sentFrames.some((f) => typeof f.instruction_addr !== "string" || !f.instruction_addr.startsWith("0x"))) {
        res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "missing instruction_addr" }));
        return;
      }

      const clipSource = (reqBody.sources || []).find((s) => s.id === "clip-project");
      const firstMod = (reqBody.modules || [])[0];
      const targetDebugId = firstMod?.debug_id || "deadbeef-1111-2222-3333-444455556666-1";
      const norm = targetDebugId.toLowerCase().replaceAll("-", "");
      const nativePath = `${norm.slice(0, 2)}/${norm.slice(2)}/debuginfo`;

      let proxyStatus = 0;
      let proxyBody = "";
      if (clipSource) {
        const localBase = getClipOrigin();
        const remoteUrl = new URL(clipSource.url);
        const fetchUrl = `${localBase}${remoteUrl.pathname}${nativePath}`;
        const proxyRes = await fetch(fetchUrl, {
          headers: clipSource.headers || {},
        });
        proxyStatus = proxyRes.status;
        if (proxyRes.ok) proxyBody = await proxyRes.text();
      }

      requests.push({
        endpoint: "/symbolicate",
        proxyStatus,
        targetDebugId,
        sentInstructionAddrs: sentFrames.map((f) => f.instruction_addr),
      });

      const foundSymbol = proxyStatus === 200 && proxyBody.startsWith("MODULE ");
      const payload = foundSymbol
        ? {
            status: "completed",
            modules: [
              {
                type: "pe",
                debug_id: targetDebugId,
                code_file: firstMod?.code_file || "MissingMod.dll",
                debug_file: firstMod?.debug_file || "MissingMod.pdb",
                image_addr: firstMod?.image_addr || "0x7ff600000000",
                image_size: firstMod?.image_size || 1024000,
                debug_status: "found",
                arch: "x86_64",
              },
            ],
            stacktraces: [
              {
                thread_id: 5001,
                is_requesting: true,
                registers: { rip: "0x7ff60000beef", rsp: "0x0000009000001000" },
                frames: [
                  {
                    status: "symbolicated",
                    instruction_addr: "0x7ff60000aaaa",
                    function: "GameLoop::Run",
                    filename: "Source/GameLoop.cpp",
                    lineno: 40,
                    package: "MissingMod.dll",
                    in_app: true,
                  },
                  {
                    status: "symbolicated",
                    instruction_addr: "0x7ff60000beef",
                    function: "BossAI::Tick",
                    filename: "Source/BossAI.cpp",
                    lineno: 215,
                    package: "MissingMod.dll",
                    in_app: true,
                  },
                ],
              },
            ],
          }
        : {
            status: "completed",
            modules: reqBody.modules || [],
            stacktraces: (reqBody.stacktraces || []).map((st, idx) => ({
              thread_id: idx,
              is_requesting: idx === 0,
              frames: (st.frames || []).map((f) => ({
                status: "missing",
                instruction_addr: f.instruction_addr || "0x0",
                in_app: true,
              })),
            })),
          };

      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
      return;
    }

    res.writeHead(404).end("not found");
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((r) => server.close(r)),
  };
}

test("Unit: Unity IL2CPP LineNumberMappings.json reverse mapping + anchor fallback + PII masking", async () => {
  const { parseIl2CppLineMap, applyIl2CppReverseMapping } = await importTs("worker/core/il2cpp-map.ts");

  const mappingJson = JSON.stringify({
    "C:\\Build\\Il2CppOutput\\Assembly-CSharp.cpp": {
      "C:\\Users\\alice\\MyUnityGame\\Assets\\Scripts\\Player.cs": {
        "1420": 42,
        "1500": 99,
      },
    },
  });
  const map = parseIl2CppLineMap(mappingJson);
  assert.ok(map);
  assert.equal(map.fileCount, 1);

  const frames = [
    { fn: "Player_TakeDamage_m1234", file: "Assembly-CSharp.cpp", line: 1420, col: null, raw: "at Player_TakeDamage_m1234 (Assembly-CSharp.cpp:1420)", inApp: true },
    { fn: "Player_TakeDamage_m1234", file: "Assembly-CSharp.cpp", line: 1423, col: null, raw: "at Player_TakeDamage_m1234 (Assembly-CSharp.cpp:1423)", inApp: true },
    { fn: "D3D12CreateDevice", file: "nvwgf2umx.dll", line: null, col: null, raw: "at D3D12CreateDevice (nvwgf2umx.dll)", inApp: false },
  ];

  const out = applyIl2CppReverseMapping(frames, map);
  assert.equal(out.mappedCount, 2);
  assert.equal(out.frames[0].line, 42);
  assert.equal(out.frames[0].file.includes("alice"), false);
  assert.ok(out.frames[0].file.endsWith("Assets/Scripts/Player.cs"));
  assert.equal(out.frames[1].line, 42);
  assert.equal(out.frames[2].file, "nvwgf2umx.dll");
});

test("Unit: Internal HMAC symbol proxy token lifecycle & path traversal validation", async () => {
  const {
    issueSymbolProxyToken,
    verifySymbolProxyToken,
    parseNativeSymbolRequestPath,
  } = await importTs("worker/core/symbol-proxy.ts");

  const env = { TOKEN_ENCRYPTION_KEY };
  const token = await issueSymbolProxyToken(env, PROJECT_ID, 120);

  await verifySymbolProxyToken(env, PROJECT_ID, token);

  await assert.rejects(
    () => verifySymbolProxyToken(env, PROJECT_B_ID, token),
    (err) => err.status === 403 && err.code === "SYMBOL_TOKEN_FORBIDDEN",
  );

  const [exp, sig] = token.split(".");
  const badSig = `${sig.slice(0, -2)}${sig.endsWith("00") ? "ff" : "00"}`;
  await assert.rejects(
    () => verifySymbolProxyToken(env, PROJECT_ID, `${exp}.${badSig}`),
    (err) => err.status === 403,
  );

  const expiredToken = await issueSymbolProxyToken(env, PROJECT_ID, 120, Math.floor(Date.now() / 1000) - 200);
  await assert.rejects(
    () => verifySymbolProxyToken(env, PROJECT_ID, expiredToken),
    (err) => err.status === 401 && err.code === "SYMBOL_TOKEN_EXPIRED",
  );

  await assert.rejects(
    () => verifySymbolProxyToken(env, PROJECT_ID, null),
    (err) => err.status === 401,
  );

  const parsed = parseNativeSymbolRequestPath("aa/bbccdd1111222233334444555566661/debuginfo");
  assert.equal(parsed.debugIdNormalized, "aabbccdd1111222233334444555566661");
  assert.ok(parsed.fileTypes.includes("breakpad"));

  const unifiedDebuginfo = parseNativeSymbolRequestPath("12/34567890abcdef1234567890abcdef1/debuginfo");
  assert.equal(unifiedDebuginfo.debugIdNormalized, "1234567890abcdef1234567890abcdef1");
  assert.ok(["pdb", "breakpad", "dsym", "elf"].every((t) => unifiedDebuginfo.fileTypes.includes(t)));

  const unifiedExecutable = parseNativeSymbolRequestPath("12/34567890abcdef1234567890abcdef1/executable");
  assert.equal(unifiedExecutable.debugIdNormalized, "1234567890abcdef1234567890abcdef1");
  assert.ok(["pe", "elf", "dsym"].every((t) => unifiedExecutable.fileTypes.includes(t)));

  const unifiedBreakpad = parseNativeSymbolRequestPath("12/34567890abcdef1234567890abcdef1/breakpad");
  assert.equal(unifiedBreakpad.debugIdNormalized, "1234567890abcdef1234567890abcdef1");
  assert.deepEqual([...unifiedBreakpad.fileTypes], ["breakpad"]);

  const unifiedIl2cpp = parseNativeSymbolRequestPath("12/34567890abcdef1234567890abcdef1/il2cpp");
  assert.equal(unifiedIl2cpp.debugIdNormalized, "1234567890abcdef1234567890abcdef1");
  assert.deepEqual([...unifiedIl2cpp.fileTypes], ["il2cpp_map"]);

  for (const badPath of ["../secret", "aa/../../etc/passwd", "aa/bb\\cc/debuginfo"]) {
    assert.throws(
      () => parseNativeSymbolRequestPath(badPath),
      (err) => err.status === 400,
    );
  }
  assert.throws(
    () => parseNativeSymbolRequestPath("aa/bbccdd11/invalidkind"),
    (err) => err.status === 404,
  );
  for (const protoKey of ["toString", "constructor", "__proto__"]) {
    assert.throws(
      () => parseNativeSymbolRequestPath(`aa/bbccdd11/${protoKey}`),
      (err) => err.status === 404,
    );
  }
});

test("Unit: Symbolicator 26.11.0 sources schema (unified layout, valid FileTypes) & non-transient error logging", async () => {
  const { buildSymbolicatorSources, symbolicateEventWithContainer } = await importTs("worker/core/symbolicator.ts");

  const VALID_SYMBOLICATOR_26_FILETYPES = new Set([
    "pe",
    "pdb",
    "portablepdb",
    "mach_debug",
    "mach_code",
    "elf_debug",
    "elf_code",
    "wasm_debug",
    "wasm_code",
    "breakpad",
    "sourcebundle",
    "uuidmap",
    "bcsymbolmap",
    "il2cpp",
    "proguard",
  ]);

  const sourcesWithPublic = await buildSymbolicatorSources(
    { APP_ORIGIN: "https://clip.releasekit.example.com", TOKEN_ENCRYPTION_KEY },
    PROJECT_ID,
    true,
  );
  assert.equal(sourcesWithPublic.length, 2);
  const clipSource = sourcesWithPublic.find((s) => s.id === "clip-project");
  const msSource = sourcesWithPublic.find((s) => s.id === "microsoft");
  assert.deepEqual(clipSource?.layout, { type: "unified" });
  assert.equal(clipSource?.url, `https://clip.releasekit.example.com/internal/symbols/${PROJECT_ID}/`);
  assert.equal(typeof clipSource?.headers?.["X-Clip-Symbol-Token"], "string");
  assert.ok(clipSource.headers["X-Clip-Symbol-Token"].length > 0);
  assert.deepEqual(msSource?.layout, { type: "symstore" });
  assert.deepEqual(msSource?.filters?.filetypes, ["pdb", "pe"]);
  for (const ft of msSource.filters.filetypes) {
    assert.ok(VALID_SYMBOLICATOR_26_FILETYPES.has(ft), `Unexpected Symbolicator FileType: ${ft}`);
  }

  const sourcesPrivateOnly = await buildSymbolicatorSources(
    { APP_ORIGIN: "https://clip.releasekit.example.com", TOKEN_ENCRYPTION_KEY },
    PROJECT_ID,
    false,
  );
  assert.equal(sourcesPrivateOnly.length, 1);
  assert.equal(sourcesPrivateOnly[0].id, "clip-project");

  const makeMockDb = () => ({
    prepare(sql) {
      const result = {
        async first() {
          if (sql.includes("project_settings")) return { retain_raw_minidump: 0, use_public_symbols: 1 };
          if (sql.includes("RETURNING used_units")) return { used_units: 60 };
          return null;
        },
        async run() {
          return { meta: { changes: 1 } };
        },
      };
      return { bind: () => result, ...result };
    },
    async batch() {
      return [];
    },
  });

  const makeSymEnv = (handler) => ({
    DB: makeMockDb(),
    TOKEN_ENCRYPTION_KEY,
    APP_ORIGIN: "https://clip.releasekit.example.com",
    SYMBOLICATOR: {
      idFromName: () => "default",
      get: () => ({ fetch: handler }),
    },
  });

  const baseTarget = {
    issueId: "11111111-1111-4111-8111-111111111199",
    eventId: "22222222-2222-4222-8222-222222222299",
    engine: "godot",
    errorName: "NativeCrash",
    message: "Minidump crash report received (pending symbolication)",
    gameVersion: "0.1.3",
    context: {},
    hasMinidump: true,
    r2MinidumpKey: null,
    r2EventKey: null,
    minidumpBytes: Buffer.from("MDMP_UNIT", "utf8"),
  };

  const fakeTokenA = `1733200000.${"a".repeat(64)}`;
  const fakeTokenB = `1733200001.${"b".repeat(64)}`;
  const fakeTokenC = `1733200002.${"c".repeat(64)}`;
  const origConsoleError = console.error;
  const logs400 = [];
  console.error = (...args) => {
    logs400.push(args.map((a) => String(a)).join(" "));
  };
  let outcome400;
  try {
    outcome400 = await symbolicateEventWithContainer(
      makeSymEnv(async () => new Response(
        `unknown variant 'pe_debug' {"X-Clip-Symbol-Token":"${fakeTokenA}"} X-Clip-Symbol-Token: ${fakeTokenB}`,
        { status: 400 },
      )),
      { circleId: CIRCLE_ID, projectId: PROJECT_ID },
      baseTarget,
    );
  } finally {
    console.error = origConsoleError;
  }
  assert.equal(outcome400.symbolicationStatus, "failed");
  const errLog400 = logs400
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .find((entry) => entry && entry.event === "clip_symbolicator_error");
  assert.ok(errLog400, "Expected clip_symbolicator_error log on HTTP 400");
  assert.equal(errLog400.projectId, PROJECT_ID);
  assert.equal(errLog400.issueId, baseTarget.issueId);
  assert.equal(errLog400.eventId, baseTarget.eventId);
  assert.ok(String(errLog400.error).includes("400"));
  assert.ok(String(errLog400.error).includes("unknown variant"));
  assert.equal(String(errLog400.error).includes(fakeTokenA), false, "Must redact JSON X-Clip-Symbol-Token value");
  assert.equal(String(errLog400.error).includes(fakeTokenB), false, "Must redact header X-Clip-Symbol-Token value");
  assert.equal(String(errLog400.error).includes("a".repeat(32)), false, "Must not leak hex digest of JSON token");
  assert.equal(String(errLog400.error).includes("b".repeat(32)), false, "Must not leak hex digest of header token");

  const logsFailed = [];
  console.error = (...args) => {
    logsFailed.push(args.map((a) => String(a)).join(" "));
  };
  let outcomeFailed;
  try {
    outcomeFailed = await symbolicateEventWithContainer(
      makeSymEnv(async () => Response.json({ status: "failed", message: `corrupt minidump header token=${fakeTokenC}` })),
      { circleId: CIRCLE_ID, projectId: PROJECT_ID },
      baseTarget,
    );
  } finally {
    console.error = origConsoleError;
  }
  assert.equal(outcomeFailed.symbolicationStatus, "failed");
  const errLogFailed = logsFailed
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .find((entry) => entry && entry.event === "clip_symbolicator_error");
  assert.ok(errLogFailed, "Expected clip_symbolicator_error log on status=failed");
  assert.equal(errLogFailed.status, "failed");
  assert.ok(String(errLogFailed.error).includes("corrupt minidump header"));
  assert.equal(String(errLogFailed.error).includes(fakeTokenC), false, "Must redact token pattern in failed message");
});

test("Unit: Queue consumer purges CLIP_INGEST_RAW rawKey on ack, 4xx, and final retry + minidumpPurged returns true", async () => {
  const { handleIngestQueueBatch } = await importTs("worker/core/sentry-store.ts");
  const { symbolicateEventWithContainer } = await importTs("worker/core/symbolicator.ts");

  const deletedKeys = [];
  const storedObjects = new Map([
    ["raw/p1/bad4xx.bin", Buffer.from("not-valid-json", "utf8")],
    ["raw/p1/finalretry.bin", Buffer.from("{\"event_id\":\"11111111111141118111111111111111\"}\n{\"type\":\"event\"}\n{}\n", "utf8")],
  ]);
  const mockR2 = {
    async get(key) {
      const buf = storedObjects.get(key);
      if (!buf) return null;
      return { arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
    },
    async delete(key) {
      deletedKeys.push(key);
      storedObjects.delete(key);
    },
  };

  let acked = 0;
  let retried = 0;
  const failingDb = {
    prepare() {
      return {
        bind() {
          return {
            async first() { throw new Error("Simulated transient D1 outage"); },
            async run() { throw new Error("Simulated transient D1 outage"); },
          };
        },
      };
    },
  };

  await handleIngestQueueBatch(
    {
      messages: [
        {
          body: { kind: "sentry_store", projectId: PROJECT_ID, circleId: CIRCLE_ID, rawKey: "raw/p1/bad4xx.bin", eventId: "e1", receivedAt: Date.now(), contentType: "application/json" },
          attempts: 1,
          ack: () => { acked += 1; },
          retry: () => { retried += 1; },
        },
        {
          body: { kind: "sentry_envelope", projectId: PROJECT_ID, circleId: CIRCLE_ID, rawKey: "raw/p1/finalretry.bin", eventId: "e2", receivedAt: Date.now(), contentType: "application/x-sentry-envelope" },
          attempts: 3,
          ack: () => { acked += 1; },
          retry: () => { retried += 1; },
        },
      ],
    },
    { CLIP_INGEST_RAW: mockR2, DB: failingDb, TOKEN_ENCRYPTION_KEY, APP_ORIGIN: "https://clip.releasekit.example.com" },
    { waitUntil: () => {} },
  );
  assert.equal(acked, 1);
  assert.equal(retried, 1);
  assert.deepEqual(deletedKeys.sort(), ["raw/p1/bad4xx.bin", "raw/p1/finalretry.bin"]);

  const purgedR2Keys = [];
  const mockDb = {
    prepare() {
      return {
        bind() {
          return {
            async first() { return { retain_raw_minidump: 0, use_public_symbols: 1 }; },
            async run() { return { success: true }; },
          };
        },
      };
    },
  };
  const outcome = await symbolicateEventWithContainer(
    {
      DB: mockDb,
      CLIP_INGEST_RAW: {
        async delete(key) { purgedR2Keys.push(key); },
      },
      TOKEN_ENCRYPTION_KEY,
      APP_ORIGIN: "https://clip.releasekit.example.com",
    },
    { circleId: CIRCLE_ID, projectId: PROJECT_ID },
    {
      issueId: "11111111-1111-4111-8111-111111111111",
      eventId: "22222222-2222-4222-8222-222222222222",
      engine: "unity",
      errorName: "NativeCrash",
      message: "minidump",
      gameVersion: "1.0.0",
      context: {},
      hasMinidump: true,
      r2MinidumpKey: "minidumps/p1/e1.dmp",
      r2EventKey: null,
    },
  );
  assert.equal(outcome.minidumpPurged, true);
  assert.deepEqual(purgedR2Keys, ["minidumps/p1/e1.dmp"]);
});

test("Integration (Miniflare): Phase 2 D1 0005, HMAC symbol proxy, sentry-cli chunk DIF upload, Symbolicator + IL2CPP + minidump auto-purge, resymbolicate & Fast-Path", { timeout: 180000 }, async () => {
  const migrationsDir = resolve(repo, "database/migrations");
  const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const migrationMap = new Map(
    await Promise.all(migrationFiles.map(async (f) => [f, await readFile(resolve(migrationsDir, f), "utf8")])),
  );

  let clipOrigin = "";
  const mockSym = await startMockSymbolicator(() => clipOrigin);

  const mf = clipRuntime({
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
        d1Databases: { DB: "clip-p2-db" },
        r2Buckets: {
          CLIP_INGEST_RAW: "clip-p2-raw",
          CLIP_EVENTS: "clip-p2-events",
          CLIP_SYMBOLS: "clip-p2-symbols",
        },
        ratelimits: {
          SSO_IP_LIMITER: { namespace_id: "2001", simple: { limit: 1000, period: 60 } },
          SSO_TOTAL_LIMITER: { namespace_id: "2002", simple: { limit: 1000, period: 60 } },
          INGEST_IP_LIMITER: { namespace_id: "2003", simple: { limit: 1000, period: 60 } },
          INGEST_CONNECTOR_LIMITER: { namespace_id: "2004", simple: { limit: 1000, period: 60 } },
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

  try {
    const mfUrl = await mf.ready;
    const accountOrigin = await seedAccount(mf, SESSION_TOKEN, [PROJECT_ID, PROJECT_B_ID]);
    clipOrigin = `http://localhost:${mfUrl.port}`;
    const db = await mf.getD1Database("DB");
    const r2Raw = await mf.getR2Bucket("CLIP_INGEST_RAW");

    for (const file of migrationFiles.filter((f) => f < "0005_")) {
      await runMigrationSql(db, migrationMap.get(file));
    }
    const nowMs = Date.now();
    await db.prepare(
      "INSERT INTO project_settings (project_id, circle_id, enabled, ingest_token_enc, ingest_token_digest, ingest_token_hint, token_rotated_at, created_at, updated_at) VALUES (?, ?, 1, 'e', 'd', '0000', ?, ?, ?)",
    ).bind(PROJECT_B_ID, CIRCLE_ID, nowMs, nowMs, nowMs).run();

    await runMigrationSql(db, migrationMap.get("0005_clip_v3_symbolication.sql"));

    const migratedSettings = await db.prepare(
      "SELECT project_id, retain_raw_minidump, use_public_symbols FROM project_settings WHERE project_id = ?",
    ).bind(PROJECT_B_ID).first();
    assert.equal(migratedSettings.project_id, PROJECT_B_ID);
    assert.equal(migratedSettings.retain_raw_minidump, 0);
    assert.equal(migratedSettings.use_public_symbols, 1);

    for (const file of migrationFiles.filter((f) => f > "0005_clip_v3_symbolication.sql")) {
      await runMigrationSql(db, migrationMap.get(file));
    }

    const authHeaders = {
      Cookie: `__Host-account_session=${SESSION_TOKEN}`,
      Origin: accountOrigin,
    };

    const hubAuth = {
      account: { id: USER_ID, email: "creator@example.com", displayName: "Phase2 Creator", avatarUrl: null, theme: "dark" },
      circles: [
        {
          id: CIRCLE_ID,
          name: "テストサークル",
          role: "owner",
          permissions: ["clip.view", "clip.manage"],
          works: [
            { id: PROJECT_ID, name: "Unity 3D Game" },
            { id: PROJECT_B_ID, name: "Other Project" },
          ],
        },
      ],
    };
    const { CLIP_HUB: clipHub } = await mf.getBindings("releasekit-account");
    async function callMcp(name, input) {
      const res = await clipHub.fetch("https://clip.internal/tools/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authorization: hubAuth, name, input }),
      });
      const json = await res.json();
      assert.equal(res.status, 200, `MCP ${name} failed: ${JSON.stringify(json)}`);
      return json.data;
    }

    const dsnRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/dsn`, { headers: authHeaders });
    assert.equal(dsnRes.status, 200);
    const { data: dsnInfo } = await dsnRes.json();
    const publicKey = new URL(dsnInfo.dsn).username;
    assert.match(publicKey, /^[a-f0-9]{32}$/);

    const dsnRejectChunk = await fetch(`${clipOrigin}/api/0/organizations/${CIRCLE_ID}/chunk-upload/`, {
      headers: { Authorization: `Bearer ${publicKey}` },
    });
    assert.equal(dsnRejectChunk.status, 403);

    const dsnRejectCheck = await fetch(`${clipOrigin}/api/0/projects/${CIRCLE_ID}/${PROJECT_ID}/files/difs/check/`, {
      method: "POST",
      headers: {
        Origin: clipOrigin,
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ debug_ids: ["aabbccdd-1111-2222-3333-444455556666-1"] }),
    });
    assert.equal(dsnRejectCheck.status, 403);

    const tokenRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/symbols/upload-token`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(tokenRes.status, 201);
    const { data: uploadTokenData } = await tokenRes.json();
    assert.ok(uploadTokenData.token.startsWith("clip_sym_"));
    const cliHeaders = { Authorization: `Bearer ${uploadTokenData.token}` };

    const csrfRes = await fetch(`${clipOrigin}/api/0/projects/${CIRCLE_ID}/${PROJECT_ID}/files/difs/check/`, {
      method: "POST",
      headers: {
        Cookie: `__Host-account_session=${SESSION_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ debug_ids: ["aabbccdd-1111-2222-3333-444455556666-1"] }),
    });
    assert.equal(csrfRes.status, 403);

    const crossProjCliRes = await fetch(`${clipOrigin}/api/0/projects/${CIRCLE_ID}/${PROJECT_B_ID}/files/difs/check/`, {
      method: "POST",
      headers: { ...cliHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ debug_ids: ["aabbccdd-1111-2222-3333-444455556666-1"] }),
    });
    assert.equal(crossProjCliRes.status, 403);

    const negotiateRes = await fetch(`${clipOrigin}/api/0/organizations/${CIRCLE_ID}/chunk-upload/`, {
      headers: cliHeaders,
    });
    assert.equal(negotiateRes.status, 200);
    const negotiateJson = await negotiateRes.json();
    assert.equal(negotiateJson.chunkSize, 8 * 1024 * 1024);
    assert.equal(negotiateJson.hashAlgorithm, "sha1");
    assert.deepEqual(negotiateJson.compression, ["gzip"]);

    const breakpadSymText = [
      "MODULE windows x86_64 AABBCCDD1111222233334444555566661 GameAssembly.pdb",
      "FILE 0 Assembly-CSharp.cpp",
      "FUNC 1234 40 0 Player_TakeDamage_m1234",
      "1234 10 1420 0",
    ].join("\n") + "\n";
    const fullSymBuf = Buffer.from(breakpadSymText, "utf8");
    const splitAt = Math.floor(fullSymBuf.length / 2);
    const chunk1 = fullSymBuf.subarray(0, splitAt);
    const chunk2 = fullSymBuf.subarray(splitAt);
    const sha1Full = sha1Hex(fullSymBuf);
    const sha1Chunk1 = sha1Hex(chunk1);
    const sha1Chunk2 = sha1Hex(chunk2);

    const chunkForm = new FormData();
    chunkForm.append("file_gzip", new Blob([gzipSync(chunk1)], { type: "application/gzip" }), sha1Chunk1);
    chunkForm.append("file_gzip", new Blob([gzipSync(chunk2)], { type: "application/gzip" }), sha1Chunk2);

    const uploadChunkRes = await fetch(`${clipOrigin}/api/0/organizations/${CIRCLE_ID}/chunk-upload/`, {
      method: "POST",
      headers: cliHeaders,
      body: chunkForm,
    });
    assert.equal(uploadChunkRes.status, 200);
    const uploadChunkJson = await uploadChunkRes.json();
    assert.equal(uploadChunkJson.uploaded.length, 2);

    const chunkOwners = await db.prepare("SELECT project_id FROM symbol_upload_chunks WHERE sha1 = ?").bind(sha1Chunk1).all();
    assert.deepEqual(chunkOwners.results.map((r) => r.project_id), [PROJECT_ID]);

    const tokenBRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_B_ID}/symbols/upload-token`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(tokenBRes.status, 201);
    const { data: uploadTokenBData } = await tokenBRes.json();

    const crossAssembleRes = await fetch(`${clipOrigin}/api/0/projects/${CIRCLE_ID}/${PROJECT_B_ID}/files/difs/assemble/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${uploadTokenBData.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        [sha1Full]: {
          name: "Stolen.sym",
          chunks: [sha1Chunk1, sha1Chunk2],
          release: "2.5.0",
        },
      }),
    });
    assert.equal(crossAssembleRes.status, 200);
    const crossAssembleJson = await crossAssembleRes.json();
    assert.equal(crossAssembleJson[sha1Full].state, "not_found");
    assert.deepEqual(crossAssembleJson[sha1Full].missingChunks, [sha1Chunk1, sha1Chunk2]);

    const stillOwned = await db.prepare("SELECT COUNT(*) AS cnt FROM symbol_upload_chunks WHERE project_id = ?").bind(PROJECT_ID).first();
    assert.equal(stillOwned.cnt, 2, "Cross-project assemble must not read or delete PROJECT_ID chunks");

    const assembleRes = await fetch(`${clipOrigin}/api/0/projects/${CIRCLE_ID}/${PROJECT_ID}/files/difs/assemble/`, {
      method: "POST",
      headers: { ...cliHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        [sha1Full]: {
          name: "GameAssembly.sym",
          chunks: [sha1Chunk1, sha1Chunk2],
          release: "2.5.0",
        },
      }),
    });
    assert.equal(assembleRes.status, 200);
    const assembleJson = await assembleRes.json();
    assert.equal(assembleJson[sha1Full].state, "ok");
    assert.equal(assembleJson[sha1Full].dif.fileType, "breakpad");
    assert.equal(assembleJson[sha1Full].dif.debugId, "aabbccdd1111222233334444555566661");

    const afterOwnAssemble = await db.prepare("SELECT COUNT(*) AS cnt FROM symbol_upload_chunks WHERE project_id = ?").bind(PROJECT_ID).first();
    assert.equal(afterOwnAssemble.cnt, 0, "PROJECT_ID assemble should clean up only its own chunks");

    const checkRes = await fetch(`${clipOrigin}/api/0/projects/${CIRCLE_ID}/${PROJECT_ID}/files/difs/check/`, {
      method: "POST",
      headers: { ...cliHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        debug_ids: [
          "aabbccdd-1111-2222-3333-444455556666-1",
          "deadbeef-1111-2222-3333-444455556666-1",
        ],
      }),
    });
    assert.equal(checkRes.status, 200);
    const checkJson = await checkRes.json();
    assert.ok(checkJson.found["aabbccdd-1111-2222-3333-444455556666-1"]);
    assert.deepEqual(checkJson.missing, ["deadbeef-1111-2222-3333-444455556666-1"]);

    const proxyPath = "aa/bbccdd1111222233334444555566661/debuginfo";
    const noTokenRes = await fetch(`${clipOrigin}/internal/symbols/${PROJECT_ID}/${proxyPath}`);
    assert.equal(noTokenRes.status, 401);

    const { issueSymbolProxyToken } = await importTs("worker/core/symbol-proxy.ts");
    const validTokenA = await issueSymbolProxyToken({ TOKEN_ENCRYPTION_KEY }, PROJECT_ID, 120);
    const wrongProjRes = await fetch(`${clipOrigin}/internal/symbols/${PROJECT_B_ID}/${proxyPath}`, {
      headers: { "X-Clip-Symbol-Token": validTokenA },
    });
    assert.equal(wrongProjRes.status, 403);

    const traversalRes = await fetch(`${clipOrigin}/internal/symbols/${PROJECT_ID}/aa/..%2fsecret/debuginfo`, {
      headers: { "X-Clip-Symbol-Token": validTokenA },
    });
    assert.equal(traversalRes.status, 400);

    const protoSegmentRes = await fetch(`${clipOrigin}/internal/symbols/${PROJECT_ID}/aa/bbccdd11/toString`, {
      headers: { "X-Clip-Symbol-Token": validTokenA },
    });
    assert.equal(protoSegmentRes.status, 404);

    const validProxyRes = await fetch(`${clipOrigin}/internal/symbols/${PROJECT_ID}/${proxyPath}`, {
      headers: { "X-Clip-Symbol-Token": validTokenA },
    });
    assert.equal(validProxyRes.status, 200);
    assert.equal(validProxyRes.headers.get("Cloudflare-CDN-Cache-Control"), "no-store");
    assert.equal(await validProxyRes.text(), breakpadSymText);

    const il2cppJson = JSON.stringify({
      "Assembly-CSharp.cpp": {
        "C:\\Users\\dev\\GameProj\\Assets\\Scripts\\Player.cs": {
          "1420": 42,
        },
      },
    });
    const il2cppForm = new FormData();
    il2cppForm.append("file", new Blob([il2cppJson], { type: "application/json" }), "LineNumberMappings.json");
    il2cppForm.append("release", "2.5.0");
    const il2cppUploadRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/symbols/dif`, {
      method: "POST",
      headers: authHeaders,
      body: il2cppForm,
    });
    assert.equal(il2cppUploadRes.status, 201);
    const il2cppUploadJson = await il2cppUploadRes.json();
    assert.equal(il2cppUploadJson.data.fileType, "il2cpp_map");

    const mdmpEventId = "10101010101040108010101010101010";
    const mdmpPayload = Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("UNITY_PLAYER_CRASH", "utf8")]);
    const mdmpEnvelope = buildBinaryEnvelope(
      { event_id: mdmpEventId, sdk: { name: "sentry.unity", version: "3.0.0" } },
      [
        {
          header: { type: "event" },
          payload: {
            event_id: mdmpEventId,
            release: "2.5.0",
            environment: "production",
            platform: "native",
            sdk: { name: "sentry.unity", version: "3.0.0" },
          },
        },
        {
          header: { type: "attachment", attachment_type: "event.minidump", filename: "crash.dmp" },
          payload: mdmpPayload,
        },
      ],
    );

    const envRes = await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}`,
      },
      body: mdmpEnvelope,
    });
    assert.equal(envRes.status, 200);

    assert.equal(mockSym.requests.length, 1);
    assert.equal(mockSym.requests[0].endpoint, "/minidump");
    assert.equal(mockSym.requests[0].hasSourcesField, true);
    assert.equal(mockSym.requests[0].hasLegacyRequestField, false);
    assert.equal(mockSym.requests[0].hasClipSource, true);
    assert.equal(mockSym.requests[0].hasMicrosoftSource, true);
    assert.equal(mockSym.requests[0].proxyStatus, 200);

    const issuesRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues?status=all`, { headers: authHeaders });
    const { data: issuesData } = await issuesRes.json();
    assert.equal(issuesData.items.length, 1);
    const nativeIssue = issuesData.items[0];
    assert.equal(nativeIssue.symbolicationStatus, "symbolized");
    assert.equal(nativeIssue.missingDebugIds.length, 0);
    assert.equal(nativeIssue.message.includes("dev@example.com"), false, "Email PII in Symbolicator crash_reason must be scrubbed");
    assert.ok(nativeIssue.errorName.includes("[EMAIL]") || nativeIssue.message.includes("[EMAIL]"));

    const detailRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues/${nativeIssue.id}`, { headers: authHeaders });
    const { data: detailData } = await detailRes.json();
    const topFrame = detailData.events[0].frames[0];
    assert.equal(topFrame.fn, "Player_TakeDamage_m1234");
    assert.equal(topFrame.instructionAddr, "0x7ff61234abcd");
    assert.equal(topFrame.line, 42);
    assert.ok(topFrame.file.endsWith("Assets/Scripts/Player.cs"), `Expected IL2CPP C# path, got ${topFrame.file}`);
    assert.equal(topFrame.file.includes("dev"), false);
    assert.equal(detailData.events[0].frames[1].fn, "D3D12CreateDevice");
    assert.equal(detailData.events[0].frames[2].fn, "RtlUserThreadStart");
    assert.equal(nativeIssue.title.includes("RtlUserThreadStart"), false, "Title must reflect crash site, not RtlUserThreadStart");
    assert.ok(nativeIssue.title.includes("Player_TakeDamage_m1234"));
    assert.equal(nativeIssue.culprit.includes("ntdll.dll"), false, "Culprit must reflect crash site, not ntdll.dll");
    assert.ok(nativeIssue.culprit.includes("Assets/Scripts/Player.cs:42"));
    assert.equal(detailData.events[0].fullEvent.threads.length, 2);
    assert.equal(detailData.events[0].fullEvent.threads[0].crashed, true);
    assert.equal(detailData.events[0].fullEvent.threads[0].registers.rip, "0x7ff61234abcd");
    assert.equal(detailData.events[0].fullEvent.modules.length, 2);
    assert.equal(detailData.events[0].fullEvent.systemInfo.cpuArch, "x86_64");

    const eventRow = await db.prepare("SELECT r2_minidump_key FROM error_events WHERE id = ?").bind(detailData.events[0].id).first();
    assert.equal(eventRow.r2_minidump_key, null);
    const rawObjects = await r2Raw.list();
    assert.equal(rawObjects.objects.filter((o) => o.key.includes("minidump")).length, 0);

    const missingEventId = "20202020202040208020202020202020";
    const missingMdmp = Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("SCENARIO_MISSING_SYM", "utf8")]);
    const missingEnv = buildBinaryEnvelope(
      { event_id: missingEventId, sdk: { name: "sentry.unreal", version: "1.0.0" } },
      [
        {
          header: { type: "event" },
          payload: { event_id: missingEventId, release: "2.5.0", platform: "native", sdk: { name: "sentry.unreal", version: "1.0.0" } },
        },
        {
          header: { type: "attachment", attachment_type: "event.minidump", filename: "ue.dmp" },
          payload: missingMdmp,
        },
      ],
    );
    const missRes = await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}`,
      },
      body: missingEnv,
    });
    assert.equal(missRes.status, 200);

    const missingCheck = await callMcp("check_missing_symbols", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
    assert.equal(missingCheck.missingSymbolIssueCount, 1);
    assert.equal(missingCheck.missing.length, 1);
    assert.equal(missingCheck.missing[0].debugId, "deadbeef-1111-2222-3333-444455556666-1");
    const missingIssueId = missingCheck.missing[0].sampleIssueId;

    const missingSymText = "MODULE windows x86_64 DEADBEEF1111222233334444555566661 MissingMod.pdb\nFUNC 100 20 0 BossAI::Tick\n";
    const missingSymForm = new FormData();
    missingSymForm.append("file", new Blob([missingSymText], { type: "text/plain" }), "MissingMod.sym");
    const uploadMissingRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/symbols/dif`, {
      method: "POST",
      headers: authHeaders,
      body: missingSymForm,
    });
    assert.equal(uploadMissingRes.status, 201);

    const listedFiles = await callMcp("list_debug_files", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
    assert.equal(listedFiles.files.length, 3);

    const resymOut = await callMcp("resymbolicate_issue", {
      circleId: CIRCLE_ID,
      projectId: PROJECT_ID,
      issueId: missingIssueId,
    });
    assert.equal(resymOut.symbolicationStatus, "symbolized");
    assert.deepEqual(resymOut.missingDebugIds, []);
    assert.equal(resymOut.frames[0].fn, "BossAI::Tick");
    assert.equal(resymOut.frames[0].file, "Source/BossAI.cpp");
    assert.equal(resymOut.frames[0].line, 215);
    assert.equal(resymOut.frames[0].instructionAddr, "0x7ff60000beef");
    assert.equal(resymOut.frames[1].fn, "GameLoop::Run");
    const symReq = mockSym.requests.find((r) => r.endpoint === "/symbolicate");
    assert.deepEqual(symReq.sentInstructionAddrs, ["0x7ff60000aaaa", "0x7ff60000beef"]);

    const httpResymRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues/${missingIssueId}/resymbolicate`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(httpResymRes.status, 200);
    const httpResymJson = await httpResymRes.json();
    assert.equal(httpResymJson.data.symbolicationStatus, "symbolized");

    const updatedSettings = await callMcp("update_project_settings", {
      circleId: CIRCLE_ID,
      projectId: PROJECT_ID,
      retainRawMinidump: true,
      usePublicSymbols: false,
    });
    assert.equal(updatedSettings.retainRawMinidump, true);
    assert.equal(updatedSettings.usePublicSymbols, false);

    const retainEventId = "30303030303040308030303030303030";
    const retainEnv = buildBinaryEnvelope(
      { event_id: retainEventId, sdk: { name: "sentry.unity", version: "3.0.0" } },
      [
        { header: { type: "event" }, payload: { event_id: retainEventId, release: "2.5.0", platform: "native" } },
        { header: { type: "attachment", attachment_type: "event.minidump", filename: "keep.dmp" }, payload: mdmpPayload },
      ],
    );
    const retainRes = await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}`,
      },
      body: retainEnv,
    });
    assert.equal(retainRes.status, 200);
    const latestSymCall = mockSym.requests[mockSym.requests.length - 1];
    assert.equal(latestSymCall.hasMicrosoftSource, false);
    const retainedObjects = await r2Raw.list();
    assert.ok(retainedObjects.objects.some((o) => o.key.includes("minidump")), "Expected raw minidump to be retained when retainRawMinidump=true");

    const symCallsBeforeJs = mockSym.requests.length;
    const jsEventId = "40404040404040408040404040404040";
    const jsEnv = buildBinaryEnvelope(
      { event_id: jsEventId, sdk: { name: "sentry.javascript.browser", version: "8.0.0" } },
      [
        {
          header: { type: "event" },
          payload: {
            event_id: jsEventId,
            platform: "javascript",
            release: "2.5.0",
            exception: {
              values: [
                {
                  type: "TypeError",
                  value: "Cannot read properties of undefined (reading 'hp')",
                  stacktrace: { frames: [{ filename: "js/plugins/Battle.js", function: "updateHp", lineno: 10, in_app: true }] },
                },
              ],
            },
          },
        },
      ],
    );
    const jsRes = await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}`,
      },
      body: jsEnv,
    });
    assert.equal(jsRes.status, 200);
    assert.equal(mockSym.requests.length, symCallsBeforeJs, "Fast-Path JS event must not invoke Symbolicator");

    const nativeNoDebugMetaId = "50505050505040508050505050505050";
    const nativeNoDebugMetaEnv = buildBinaryEnvelope(
      { event_id: nativeNoDebugMetaId, sdk: { name: "sentry.native", version: "0.7.0" } },
      [
        {
          header: { type: "event" },
          payload: {
            event_id: nativeNoDebugMetaId,
            platform: "native",
            release: "2.5.0",
            exception: {
              values: [
                {
                  type: "SIGSEGV",
                  value: "Segmentation fault",
                  stacktrace: {
                    frames: [{ instruction_addr: "0x7ff600001234", in_app: true }],
                  },
                },
              ],
            },
          },
        },
      ],
    );
    const nativeNoMetaRes = await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}`,
      },
      body: nativeNoDebugMetaEnv,
    });
    assert.equal(nativeNoMetaRes.status, 200);
    assert.equal(mockSym.requests.length, symCallsBeforeJs, "Pending native event without minidump or debug_meta images must not invoke Container");

    const budgetMod = await importTs("worker/core/budget-governor.ts");
    assert.equal(budgetMod.DEFAULT_PROJECT_DAILY_CONTAINER_GIB_S_LIMIT, 720);
    const capProjA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const capProjB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    for (let i = 0; i < 12; i += 1) {
      assert.equal(await budgetMod.reserveContainerBudget({ DB: db }, capProjA, 60), true, `Call ${i + 1} for capProjA should succeed`);
    }
    assert.equal(await budgetMod.reserveContainerBudget({ DB: db }, capProjA, 60), false, "13th call (780 GiB-s) must exceed per-project cap 720");
    assert.equal(await budgetMod.reserveContainerBudget({ DB: db }, capProjB, 60), true, "Separate project must keep its own container quota");
  } finally {
    await mf.dispose();
    await mockSym.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
