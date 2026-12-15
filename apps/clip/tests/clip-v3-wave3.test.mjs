import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync, deflateSync, deflateRawSync } from "node:zlib";
import { readdirSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import { CIRCLE_ID, USER_ID, ACCOUNT_SESSION_ID, clipRuntime, seedAccount } from "./account-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const tmpDir = resolve(repo, "test-results/wave3-unit-bundles");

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

const CIRCLE_DEL_ID = "11111111-1111-4111-8111-222222222222";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_B_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_DEL_ID = "44444444-4444-4444-8444-555555555555";
const SESSION_TOKEN = "wave3-session-token-value-1234567890";
const TOKEN_ENCRYPTION_KEY = "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF";

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function sha256Base64Url(value) {
  return createHash("sha256").update(value).digest("base64url");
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
    plugins: [
      {
        name: "stub-cf-workers",
        setup(build) {
          build.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
            path: "cloudflare:workers",
            namespace: "stub-cf",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub-cf" }, () => ({
            contents: "export class WorkerEntrypoint {}",
            loader: "js",
          }));
          build.onResolve({ filter: /^@sentry\/cloudflare$/ }, () => ({
            path: "@sentry/cloudflare",
            namespace: "stub-sentry",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub-sentry" }, () => ({
            contents: "export function captureException() {}",
            loader: "js",
          }));
        },
      },
    ],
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

function parseMultipartSimple(buf, contentType) {
  const match = /boundary=([^;\s"]+)/iu.exec(contentType || "");
  if (!match) return {};
  const boundary = Buffer.from(`--${match[1]}`);
  const out = {};
  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    pos += boundary.length;
    if (buf[pos] === 45 && buf[pos + 1] === 45) break;
    if (buf[pos] === 13 && buf[pos + 1] === 10) pos += 2;
    const headerEnd = buf.indexOf(Buffer.from("\r\n\r\n"), pos);
    if (headerEnd === -1) break;
    const headersText = buf.subarray(pos, headerEnd).toString("utf8");
    const nameMatch = /name="([^"]+)"/iu.exec(headersText);
    const bodyStart = headerEnd + 4;
    const nextBoundary = buf.indexOf(boundary, bodyStart);
    if (nextBoundary === -1) break;
    let bodyEnd = nextBoundary;
    if (buf[bodyEnd - 2] === 13 && buf[bodyEnd - 1] === 10) bodyEnd -= 2;
    if (nameMatch) {
      out[nameMatch[1]] = buf.subarray(bodyStart, bodyEnd);
    }
    pos = nextBoundary;
  }
  return out;
}

function startWave3MockSymbolicator(getClipOrigin) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyBuf = Buffer.concat(chunks);
    const url = new URL(req.url, "http://127.0.0.1");

    if (url.pathname === "/minidump") {
      const parts = parseMultipartSimple(bodyBuf, req.headers["content-type"] || "");
      const sourcesList = parts.sources ? JSON.parse(parts.sources.toString("utf8")) : [];
      const minidumpBuf = parts.upload_file_minidump || Buffer.alloc(0);
      const minidumpText = minidumpBuf.toString("utf8");
      const clipSource = sourcesList.find((s) => s.id === "clip-project");

      let scenario = "bug_a";
      if (minidumpText.includes("SCENARIO_SPLIT")) scenario = "split";
      else if (minidumpText.includes("SCENARIO_MERGE_OWNER")) scenario = "merge_owner";
      else if (minidumpText.includes("SCENARIO_KOTONE_GZ")) scenario = "kotone_gz";

      const targetDebugId = scenario === "kotone_gz"
        ? "feedface-1234-5678-9abc-def012345678-0"
        : "abcd1234-5678-90ab-cdef-111122223333-0";
      const norm = targetDebugId.toLowerCase().replaceAll("-", "");
      const nativePath = `${norm.slice(0, 2)}/${norm.slice(2)}/breakpad`;

      let proxyStatus = 0;
      let proxyContentType = "";
      let proxyContentEncoding = null;
      let proxyRawHead = [];
      let proxyTextHead = "";
      if (clipSource) {
        const localBase = getClipOrigin();
        const remoteUrl = new URL(clipSource.url);
        const proxyRes = await fetch(`${localBase}${remoteUrl.pathname}${nativePath}`, {
          headers: clipSource.headers || {},
        });
        proxyStatus = proxyRes.status;
        proxyContentType = proxyRes.headers.get("content-type") || "";
        proxyContentEncoding = proxyRes.headers.get("content-encoding");
        const ab = Buffer.from(await proxyRes.arrayBuffer());
        proxyRawHead = [ab[0], ab[1]];
        if (proxyRes.ok) {
          const plain = ab[0] === 0x1f && ab[1] === 0x8b ? gunzipSync(ab) : ab;
          proxyTextHead = plain.toString("utf8", 0, 256);
        }
      }

      requests.push({
        endpoint: "/minidump",
        scenario,
        proxyStatus,
        proxyContentType,
        proxyContentEncoding,
        proxyRawHead,
      });

      if (scenario === "split") {
        // Distinct stack from Bug A so splitting produces a second issue cleanly
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          status: "completed",
          crash_reason: "EXCEPTION_ILLEGAL_INSTRUCTION",
          system_info: { os_name: "Windows", os_version: "10.0.22621", cpu_arch: "x86_64" },
          modules: [{ type: "pe", debug_id: targetDebugId, debug_status: "found", arch: "x86_64" }],
          stacktraces: [{
            thread_id: 2,
            is_requesting: true,
            frames: [
              { status: "symbolicated", instruction_addr: "0x7ff60000c111", function: "AudioEngine::MixFrame", filename: "Audio.cpp", lineno: 77, package: "os-kotone.exe", in_app: true },
              { status: "symbolicated", instruction_addr: "0x7ffa00001111", function: "RtlUserThreadStart", filename: "ntdll.dll", package: "ntdll.dll", in_app: false },
            ],
          }],
        }));
        return;
      }

      if (scenario === "merge_owner" || scenario === "bug_a") {
        // Real Symbolicator 26.11.0 FrameOrder::CalleeFirst: frames[0] is the crash site, RtlUserThreadStart is last!
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          status: "completed",
          crash_reason: "EXCEPTION_ACCESS_VIOLATION_READ",
          system_info: { os_name: "Windows", os_version: "11.0.26100", cpu_arch: "x86_64" },
          modules: [
            { type: "pe", debug_id: targetDebugId, code_file: "C:\\Game\\os-kotone.exe", debug_file: "os-kotone.pdb", debug_status: "found", arch: "x86_64" },
            { type: "pe", debug_id: "99999999-0000-1111-2222-333344445555-0", code_file: "C:\\Windows\\System32\\ntdll.dll", debug_file: "ntdll.pdb", debug_status: "found", arch: "x86_64" },
          ],
          stacktraces: [{
            thread_id: 1,
            is_requesting: true,
            frames: [
              { status: "symbolicated", instruction_addr: "0x7ff600001234", function: "CrashSite::Trigger", filename: "src/gameplay/note_judge.cpp", lineno: 215, package: "os-kotone.exe", in_app: true },
              { status: "symbolicated", instruction_addr: "0x7ff600005678", function: "MidCaller::Run", filename: "src/main_loop.cpp", lineno: 94, package: "os-kotone.exe", in_app: true },
              { status: "symbolicated", instruction_addr: "0x7ffa00001111", function: "RtlUserThreadStart", filename: "ntdll.dll", package: "ntdll.dll", in_app: false },
            ],
          }],
        }));
        return;
      }

      const okGz = scenario === "kotone_gz" && proxyStatus === 200 && proxyTextHead.includes("Kotone::RenderFrame");
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        status: "completed",
        crash_reason: "EXCEPTION_ACCESS_VIOLATION_WRITE",
        system_info: { os_name: "Windows", os_version: "11.0.22631", cpu_arch: "x86_64" },
        modules: [
          {
            type: "pe",
            debug_id: targetDebugId,
            code_id: "ffffffff9999",
            code_file: "os-kotone.exe",
            debug_file: "os-kotone.pdb",
            debug_status: okGz ? "found" : "missing",
            arch: "x86_64",
          },
        ],
        stacktraces: [{
          thread_id: 9,
          is_requesting: true,
          frames: [
            { status: okGz ? "symbolicated" : "missing", instruction_addr: "0x7ff600009010", function: okGz ? "Kotone::RenderFrame" : undefined, filename: okGz ? "Render.cpp" : undefined, lineno: okGz ? 42 : undefined, package: "os-kotone.exe", in_app: true },
            { status: "symbolicated", instruction_addr: "0x7ffa00001111", function: "RtlUserThreadStart", filename: "ntdll.dll", package: "ntdll.dll", in_app: false },
          ],
        }],
      }));
      return;
    }

    if (url.pathname === "/symbolicate") {
      const reqBody = JSON.parse(bodyBuf.toString("utf8"));
      const firstMod = (reqBody.modules || [])[0];
      const targetDebugId = firstMod?.debug_id || "feedface-1234-5678-9abc-def012345678-0";
      const norm = targetDebugId.toLowerCase().replaceAll("-", "");
      const clipSource = (reqBody.sources || []).find((s) => s.id === "clip-project");
      let found = false;
      if (clipSource) {
        const localBase = getClipOrigin();
        const remoteUrl = new URL(clipSource.url);
        const proxyRes = await fetch(`${localBase}${remoteUrl.pathname}${norm.slice(0, 2)}/${norm.slice(2)}/breakpad`, {
          headers: clipSource.headers || {},
        });
        if (proxyRes.ok) {
          const ab = Buffer.from(await proxyRes.arrayBuffer());
          const plain = ab[0] === 0x1f && ab[1] === 0x8b ? gunzipSync(ab) : ab;
          found = plain.toString("utf8", 0, 256).includes("Kotone::RenderFrame");
        }
      }
      // /symbolicate returns caller-first matching our reversed input!
      const sent = (reqBody.stacktraces?.[0]?.frames ?? []).slice();
      requests.push({ endpoint: "/symbolicate", sentCount: sent.length, found });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        status: "completed",
        modules: [{ type: "pe", debug_id: targetDebugId, debug_status: found ? "found" : "missing", arch: "x86_64" }],
        stacktraces: [{
          thread_id: 0,
          is_requesting: true,
          frames: sent.map((f, i) => ({
            status: found ? "symbolicated" : "missing",
            instruction_addr: f.instruction_addr,
            function: i === sent.length - 1 ? "CrashLeaf::DirectSymbolicate" : "OuterCaller::Entry",
            filename: "src/direct.cpp",
            lineno: 100 + i,
            package: "os-kotone.exe",
            in_app: true,
          })),
        }],
      }));
      return;
    }

    res.writeHead(404).end("not found");
  });

  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolvePromise({
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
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

function makeLargeBreakpadSymGz({ debugId, codeId, objectName = "os-kotone.pdb", primaryFn = "Kotone::RenderFrame" }) {
  const lines = [
    `MODULE windows x86_64 ${debugId} ${objectName}`,
    ...(codeId ? [`INFO CODE_ID ${codeId} os-kotone.exe`] : []),
    "FILE 0 src/render.cpp",
    `FUNC 9010 40 0 ${primaryFn}`,
    "9010 10 42 0",
  ];
  for (let i = 0; i < 2200; i += 1) {
    lines.push(`FUNC ${(0x10000 + i * 32).toString(16)} 18 0 Game::Step_${i}_VeryLongBreakpadSymbolPaddingLine`);
  }
  const plainBuf = Buffer.from(`${lines.join("\n")}\n`, "utf8");
  return { plainBuf, gzBuf: gzipSync(plainBuf) };
}

test("Wave 3 Unit: 200 MiB config, Breakpad INFO CODE_ID, 16 KiB streaming gunzip head", async () => {
  const budget = await importTs("worker/core/budget-governor.ts");
  const symbolsMod = await importTs("worker/routes/symbols.ts");
  const facetsMod = await importTs("worker/core/issue-facets.ts");

  assert.equal(budget.DEFAULT_MAX_SYMBOLS_BYTES, 1_288_490_188);
  assert.equal(budget.DEFAULT_PROJECT_SYMBOLS_MAX_BYTES, 200 * 1024 * 1024);
  assert.equal(budget.DEFAULT_MAX_EVENTS_BYTES, 643_825_664);
  assert.equal(budget.DEFAULT_MAX_RAW_BYTES, 200 * 1024 * 1024);
  assert.equal(budget.DEFAULT_DAILY_CONTAINER_GIB_S_LIMIT, 1_080);
  assert.equal(budget.DEFAULT_MONTHLY_CONTAINER_GIB_S_LIMIT, 32_400);

  const wranglerText = await readFile(resolve(repo, "wrangler.jsonc"), "utf8");
  assert.match(wranglerText, /"CLIP_PROJECT_SYMBOLS_MAX_BYTES":\s*"209715200"/u);
  assert.match(wranglerText, /"CLIP_MAX_SYMBOLS_BYTES":\s*"1288490188"/u);
  assert.match(wranglerText, /"CLIP_MAX_EVENTS_BYTES":\s*"643825664"/u);
  assert.match(wranglerText, /"CLIP_MAX_RAW_BYTES":\s*"209715200"/u);
  assert.match(wranglerText, /"CLIP_DAILY_CONTAINER_GIB_S_LIMIT":\s*"1080"/u);
  assert.match(wranglerText, /"CLIP_MONTHLY_CONTAINER_GIB_S_LIMIT":\s*"32400"/u);

  const plainSym = [
    "MODULE windows x86_64 FEEDFACE123456789ABCDEF0123456780 os-kotone.pdb",
    "INFO CODE_ID 66ABCDEF123400 os-kotone.exe",
    "FILE 0 Render.cpp",
  ].join("\n");
  const parsed = symbolsMod.parseBreakpadHeader(plainSym);
  assert.ok(parsed);
  assert.equal(parsed.debugId, "feedface123456789abcdef0123456780");
  assert.equal(parsed.codeId, "66abcdef123400");
  assert.equal(parsed.arch, "x86_64");
  assert.equal(parsed.objectName, "os-kotone.pdb");

  // Uncompressed payload > 100 KiB; streamGunzipHead must return exactly first 16 KiB cleanly
  const { plainBuf, gzBuf } = makeLargeBreakpadSymGz({
    debugId: "FEEDFACE123456789ABCDEF0123456780",
    codeId: "66ABCDEF123400",
  });
  assert.ok(plainBuf.byteLength > 100 * 1024);
  assert.equal(symbolsMod.isGzipBytes(gzBuf), true);
  const head = await symbolsMod.streamGunzipHead(new Uint8Array(gzBuf));
  assert.equal(head.byteLength, 16 * 1024);
  const headText = new TextDecoder().decode(head);
  const gzParsed = symbolsMod.parseBreakpadHeader(headText);
  assert.equal(gzParsed?.debugId, "feedface123456789abcdef0123456780");
  assert.equal(gzParsed?.codeId, "66abcdef123400");

  await assert.rejects(
    () => symbolsMod.streamGunzipHead(new Uint8Array([0x1f, 0x8b, 0xff, 0xff, 0x00])),
    (err) => err?.code === "INVALID_GZIP",
  );

  // >373 KiB compressed Breakpad .sym.gz (like real libsentry) & >1.5 MiB compressed (like Godot)
  const realLines = [
    "MODULE windows x86_64 82FCF8BB47DA494DB9BAA7E1C782ADF91 libsentry.windows.release.x86_64.pdb",
    "INFO CODE_ID 66ABCDEF123400 libsentry.dll",
    "FILE 0 src/sentry_core.c",
  ];
  for (let i = 0; i < 40000; i += 1) {
    realLines.push(`FUNC ${(0x1000 + i * 32).toString(16)} 20 0 sentry_fn_${i}_${((i * 2654435761) >>> 0).toString(16)}`);
  }
  const largeCompressedSymGz = gzipSync(Buffer.from(`${realLines.join("\n")}\n`, "utf8"));
  assert.ok(largeCompressedSymGz.byteLength > 373 * 1024, `expected >373 KiB gz, got ${largeCompressedSymGz.byteLength}`);
  const largeHead = await symbolsMod.streamGunzipHead(new Uint8Array(largeCompressedSymGz));
  assert.equal(largeHead.byteLength, 16 * 1024);
  const largeParsed = symbolsMod.parseBreakpadHeader(new TextDecoder().decode(largeHead));
  assert.equal(largeParsed?.debugId, "82fcf8bb47da494db9baa7e1c782adf91");
  assert.equal(largeParsed?.codeId, "66abcdef123400");

  const multiMibGz = gzipSync(Buffer.concat([
    Buffer.from("MODULE windows x86_64 AABBCCDD11223344556677889900AABB1 os-kotone.pdb\nINFO CODE_ID 778899001122 os-kotone.exe\n", "utf8"),
    randomBytes(1500 * 1024),
  ]));
  assert.ok(multiMibGz.byteLength > 1500 * 1024);
  const multiHead = await symbolsMod.streamGunzipHead(new Uint8Array(multiMibGz));
  assert.equal(multiHead.byteLength, 16 * 1024);
  assert.equal(symbolsMod.parseBreakpadHeader(new TextDecoder().decode(multiHead))?.debugId, "aabbccdd11223344556677889900aabb1");

  // Gzip bomb (10 MiB zeros -> ~10 KiB gz) stops at 16 KiB
  const bombHead = await symbolsMod.streamGunzipHead(new Uint8Array(gzipSync(Buffer.alloc(10 * 1024 * 1024, 0))));
  assert.equal(bombHead.byteLength, 16 * 1024);

  // Truncated small gzip rejects with 400 INVALID_GZIP
  const truncSmall = gzipSync(Buffer.from("hello world\n")).subarray(0, 12);
  await assert.rejects(
    () => symbolsMod.streamGunzipHead(new Uint8Array(truncSmall)),
    (err) => err?.status === 400 && err?.code === "INVALID_GZIP",
  );

  // Tolerant multipart fallback for .NET MultipartFormDataContent (quoted boundary + unquoted name/filename)
  const dotnetBoundary = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
  const dotnetBody = Buffer.concat([
    Buffer.from(
      `--${dotnetBoundary}\r\n`
      + `Content-Type: application/octet-stream\r\n`
      + `Content-Disposition: form-data; name=file; filename=libsentry.sym.gz; filename*=utf-8''libsentry.sym.gz\r\n\r\n`,
      "utf8",
    ),
    Buffer.from([0x1f, 0x8b, 0x08, 0x00]),
    Buffer.from(
      `\r\n--${dotnetBoundary}\r\n`
      + `Content-Type: text/plain; charset=utf-8\r\n`
      + `Content-Disposition: form-data; name=release\r\n\r\n`
      + `0.1.3\r\n--${dotnetBoundary}--\r\n`,
      "utf8",
    ),
  ]);
  const parsedDotnetForm = await symbolsMod.parseMultipartFormDataTolerant(
    new Uint8Array(dotnetBody),
    `multipart/form-data; boundary="${dotnetBoundary}"`,
  );
  const dotnetFile = parsedDotnetForm.get("file");
  assert.ok(dotnetFile instanceof File);
  assert.equal(dotnetFile.name, "libsentry.sym.gz");
  assert.deepEqual(Array.from(new Uint8Array(await dotnetFile.arrayBuffer())), [0x1f, 0x8b, 0x08, 0x00]);
  assert.equal(parsedDotnetForm.get("release"), "0.1.3");

  // Malformed multipart rejects with 400 INVALID_MULTIPART (never 500)
  await assert.rejects(
    () => symbolsMod.parseMultipartFormDataTolerant(new Uint8Array(Buffer.from("not-multipart")), "multipart/form-data; boundary=abc"),
    (err) => err?.status === 400 && err?.code === "INVALID_MULTIPART",
  );

  assert.equal(facetsMod.normalizeOsFacetValue("Windows", "11", "windows"), "Windows 11");
  assert.equal(facetsMod.normalizeOsFacetValue("", "", "unknown"), "");
  assert.equal(facetsMod.MAX_ISSUE_FACETS_PER_TYPE, 32);

  const proxyMod = await importTs("worker/core/symbol-proxy.ts");
  assert.throws(
    () => proxyMod.parseNativeSymbolRequestPath("------/debuginfo"),
    (err) => err?.status === 400 && err?.code === "INVALID_SYMBOL_PATH",
  );

  // Weekly Security Unit: envelope decompression limits, streaming gzip/deflate, and 256 MiB .sym.gz bomb cap
  const envSecMod = await importTs("worker/core/sentry-envelope.ts");
  assert.equal(envSecMod.ENVELOPE_DECOMPRESSED_MAX_BYTES, 25 * 1024 * 1024);
  assert.equal(symbolsMod.BREAKPAD_GZIP_MAX_DECOMPRESSED_BYTES, 256 * 1024 * 1024);

  const makeChunkedStream = (buf, chunkSize = 7) => new ReadableStream({
    start(controller) {
      for (let i = 0; i < buf.byteLength; i += chunkSize) {
        controller.enqueue(new Uint8Array(buf.subarray(i, i + chunkSize)));
      }
      controller.close();
    },
  });

  const sampleJson = Buffer.from(JSON.stringify({ message: "streamed-ok", n: 42 }), "utf8");
  const gzOut = await envSecMod.readAndDecompressRequestBytes(
    new Request("https://clip.releasekit.example.com/api/1/envelope/", {
      method: "POST",
      headers: { "Content-Encoding": "gzip" },
      body: makeChunkedStream(gzipSync(sampleJson)),
      duplex: "half",
    }),
  );
  assert.equal(Buffer.from(gzOut).toString("utf8"), sampleJson.toString("utf8"));

  const implicitGzOut = await envSecMod.readAndDecompressRequestBytes(
    new Request("https://clip.releasekit.example.com/api/1/envelope/", {
      method: "POST",
      body: makeChunkedStream(gzipSync(sampleJson)),
      duplex: "half",
    }),
  );
  assert.equal(Buffer.from(implicitGzOut).toString("utf8"), sampleJson.toString("utf8"));

  const deflateOut = await envSecMod.readAndDecompressRequestBytes(
    new Request("https://clip.releasekit.example.com/api/1/envelope/", {
      method: "POST",
      headers: { "Content-Encoding": "deflate" },
      body: makeChunkedStream(deflateSync(sampleJson)),
      duplex: "half",
    }),
  );
  assert.equal(Buffer.from(deflateOut).toString("utf8"), sampleJson.toString("utf8"));

  const deflateRawOut = await envSecMod.readAndDecompressRequestBytes(
    new Request("https://clip.releasekit.example.com/api/1/envelope/", {
      method: "POST",
      headers: { "Content-Encoding": "deflate" },
      body: makeChunkedStream(deflateRawSync(sampleJson)),
      duplex: "half",
    }),
  );
  assert.equal(Buffer.from(deflateRawOut).toString("utf8"), sampleJson.toString("utf8"));

  await assert.rejects(
    () => envSecMod.readAndDecompressRequestBytes(
      new Request("https://clip.releasekit.example.com/api/1/store/", {
        method: "POST",
        headers: { "Content-Encoding": "gzip" },
        body: makeChunkedStream(gzipSync(Buffer.alloc(envSecMod.STORE_MAX_BYTES + 1024, 97)), 1024),
        duplex: "half",
      }),
      { compressedMaxBytes: envSecMod.STORE_MAX_BYTES, decompressedMaxBytes: envSecMod.STORE_MAX_BYTES },
    ),
    (err) => err?.status === 413 && err?.code === "PAYLOAD_TOO_LARGE",
  );

  await assert.rejects(
    () => envSecMod.readAndDecompressRequestBytes(
      new Request("https://clip.releasekit.example.com/api/1/envelope/", {
        method: "POST",
        headers: { "Content-Encoding": "gzip" },
        body: makeChunkedStream(gzipSync(Buffer.alloc(26 * 1024 * 1024, 98)), 16 * 1024),
        duplex: "half",
      }),
    ),
    (err) => err?.status === 413 && err?.code === "PAYLOAD_TOO_LARGE",
  );

  // Full-stream 256 MiB+ .sym.gz bomb rejects with 413 DEBUG_FILE_TOO_LARGE
  const symHeaderPrefix = Buffer.from(
    `MODULE windows x86_64 AAAA11112222333344445555666677770 game.pdb\nINFO CODE_ID 112233445566 game.exe\n${"FUNC 10 10 0 f\n".repeat(1200)}`,
    "utf8",
  );
  const bigBombPlain = Buffer.concat([symHeaderPrefix, Buffer.alloc(257 * 1024 * 1024, 0)]);
  const bigBombGz = new Uint8Array(gzipSync(bigBombPlain));
  await assert.rejects(
    () => symbolsMod.streamGunzipHead(bigBombGz),
    (err) => err?.status === 413 && err?.code === "DEBUG_FILE_TOO_LARGE",
  );

  // Mid-stream corrupt tail (valid >16 KiB header followed by corrupt gzip bytes) must reject 400 INVALID_GZIP
  const validLargeSym = gzipSync(Buffer.concat([symHeaderPrefix, randomBytes(64 * 1024)]));
  const corruptTailSym = new Uint8Array(validLargeSym.subarray(0, validLargeSym.byteLength - 8));
  await assert.rejects(
    () => symbolsMod.streamGunzipHead(corruptTailSym),
    (err) => err?.status === 400 && err?.code === "INVALID_GZIP",
  );

  // Concatenated multi-member gzip must reject cleanly with 400 INVALID_GZIP
  const concatGz = new Uint8Array(Buffer.concat([gzipSync(symHeaderPrefix), gzipSync(Buffer.from("FUNC 20 10 0 g\n", "utf8"))]));
  await assert.rejects(
    () => symbolsMod.streamGunzipHead(concatGz),
    (err) => err?.status === 400 && err?.code === "INVALID_GZIP",
  );

  await rm(tmpDir, { recursive: true, force: true });
});

test("Wave 3 Integration (Miniflare): Bug A, Bug B, facets, search, deletions, 180d cleanup, .sym.gz & proxy priority", { timeout: 240000 }, async () => {
  const migrationsDir = resolve(repo, "database/migrations");
  const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const migrationMap = new Map(
    await Promise.all(migrationFiles.map(async (f) => [f, await readFile(resolve(migrationsDir, f), "utf8")])),
  );

  let clipOrigin = "";
  const mockSym = await startWave3MockSymbolicator(() => clipOrigin);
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
          d1Databases: { DB: "clip-wave3-db" },
          r2Buckets: {
            CLIP_INGEST_RAW: "clip-wave3-raw",
            CLIP_EVENTS: "clip-wave3-events",
            CLIP_SYMBOLS: "clip-wave3-symbols",
          },
          ratelimits: {
            SSO_IP_LIMITER: { namespace_id: "6001", simple: { limit: 1000, period: 60 } },
            SSO_TOTAL_LIMITER: { namespace_id: "6002", simple: { limit: 1000, period: 60 } },
            INGEST_IP_LIMITER: { namespace_id: "6003", simple: { limit: 5000, period: 60 } },
            INGEST_CONNECTOR_LIMITER: { namespace_id: "6004", simple: { limit: 5000, period: 60 } },
            INGEST_GLOBAL_LIMITER: { namespace_id: "6005", simple: { limit: 5000, period: 60 } },
            SYMBOL_UPLOAD_LIMITER: { namespace_id: "6006", simple: { limit: 5000, period: 60 } },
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
    clipOrigin = `http://localhost:${mfUrl.port}`;
    const db = await mf.getD1Database("DB");
    const r2Events = await mf.getR2Bucket("CLIP_EVENTS");
    const r2Symbols = await mf.getR2Bucket("CLIP_SYMBOLS");
    const { CLIP_HUB: clipHub } = await mf.getBindings("releasekit-account");

    for (const file of migrationFiles.filter((f) => f < "0010_")) {
      await runMigrationSql(db, migrationMap.get(file));
    }

    const nowMs = Date.now();

    // Seed pre-0010 issue + event to test 0010 backfill
    const backfillIssueId = "90000000-0000-4000-8000-000000000001";
    await db.prepare(
      "INSERT INTO project_settings (project_id, circle_id, enabled, ingest_token_enc, ingest_token_digest, ingest_token_hint, token_rotated_at, created_at, updated_at) VALUES (?, ?, 1, 'e', 'd', '0000', ?, ?, ?)",
    ).bind(PROJECT_ID, CIRCLE_ID, nowMs, nowMs, nowMs).run();
    await db.prepare(
      `INSERT INTO error_issues (
        id, circle_id, project_id, fingerprint, engine, status, error_name, message, title,
        plain_title, plain_summary, ai_summary_source, culprit, sample_stack, sample_frames_json,
        sample_context_json, sample_breadcrumbs_json, occurrence_count, event_count, affected_users_count,
        first_version, latest_version, first_seen_at, last_seen_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'godot', 'open', 'PreErr', 'old', 'PreErr: old', 'PreErr', 'old', 'rule', '', '', '[]', '{}', '[]', 2, 1, 1, '0.9.0', '0.9.0', ?, ?, ?, ?)`,
    ).bind(backfillIssueId, CIRCLE_ID, PROJECT_ID, "backfill-fp-1", nowMs - 10_000, nowMs - 10_000, nowMs - 10_000, nowMs - 10_000).run();
    await db.prepare(
      `INSERT INTO error_events (
        id, issue_id, circle_id, project_id, external_id, external_revision, engine, engine_version,
        error_name, message, stack, frames_json, game_version, platform, user_agent, engine_context_json,
        breadcrumbs_json, occurrences, reporter_hash, occurred_at, received_at, os_name, os_version, gpu_name
      ) VALUES (?, ?, ?, ?, 'bf-ev-1', 1, 'godot', '', 'PreErr', 'old', '', '[]', '0.9.0', 'Linux', '', '{}', '[]', 2, 'rh-bf', ?, ?, 'Linux', '6.8', 'AMD Radeon RX 7800 XT')`,
    ).bind("90000000-0000-4000-8000-000000000002", backfillIssueId, CIRCLE_ID, PROJECT_ID, nowMs - 10_000, nowMs - 10_000).run();

    await runMigrationSql(db, migrationMap.get("0010_wave3_search_facets_and_rotation.sql"));

    const backfilledFacets = await db.prepare(
      "SELECT facet_type, facet_value, occurrence_count FROM issue_facets WHERE issue_id = ? ORDER BY facet_type ASC",
    ).bind(backfillIssueId).all();
    assert.deepEqual(
      backfilledFacets.results.map((r) => [r.facet_type, r.facet_value, r.occurrence_count]),
      [
        ["gpu", "AMD Radeon RX 7800 XT", 2],
        ["os", "Linux 6.8", 2],
        ["version", "0.9.0", 2],
      ],
    );

    const authHeaders = {
      Cookie: `__Host-account_session=${SESSION_TOKEN}`,
      Origin: accountOrigin,
    };
    const hubAuth = {
      account: { id: USER_ID, email: "creator@example.com", displayName: "Wave3 Creator", avatarUrl: null, theme: "dark" },
      circles: [
        {
          id: CIRCLE_ID,
          name: "テストサークル",
          role: "owner",
          permissions: ["clip.view", "clip.manage"],
          works: [
            { id: PROJECT_ID, name: "os-kotone" },
            { id: PROJECT_B_ID, name: "delete-target" },
          ],
        },
      ],
    };
    async function callMcp(name, input) {
      const res = await clipHub.fetch("https://clip.internal/tools/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authorization: hubAuth, name, input }),
      });
      const json = await res.json();
      assert.equal(res.status, 200, JSON.stringify(json));
      return json.data;
    }

    const dsnOut = await callMcp("get_dsn_setup", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
    const publicKey = new URL(dsnOut.dsn).username;
    assert.match(publicKey, /^[a-f0-9]{32}$/);
    const uploadTokenRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/symbols/upload-token`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(uploadTokenRes.status, 201);
    const { data: uploadTok } = await uploadTokenRes.json();
    const symHeaders = { Authorization: `Bearer ${uploadTok.token}` };

    // Disable spike sampling during tests so 25 rapid identical events all persist & accumulate
    await callMcp("update_project_settings", {
      circleId: CIRCLE_ID,
      projectId: PROJECT_ID,
      spikeThresholdPerMin: 5000,
    });

    // ---------------------------------------------------------
    // 1. Bug B regression + Bug A (/minidump CalleeFirst order)
    // ---------------------------------------------------------
    const bugAEventId = "10101010101040108010101010101010";
    const bugAMdmp = Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("BUG_A_TEST", "utf8")]);
    const rawEventPayload = {
      event_id: bugAEventId,
      platform: "native",
      release: "3.0.0",
      environment: "production",
      contexts: { gpu: { name: "NVIDIA RTX 4080" } },
    };
    const [sharedMod, envMod] = await Promise.all([
      importTs("shared/clip-sentry.ts"),
      importTs("worker/core/sentry-envelope.ts"),
    ]);
    const normalizedPending = envMod.normalizeSentryEventPayload(rawEventPayload, {
      hasMinidump: true,
      minidumpFilename: "bug_a.dmp",
    });
    const oldPlaceholderFp = sha256Hex(
      sharedMod.buildFingerprintInputV3({
        engine: normalizedPending.engine,
        errorName: normalizedPending.errorName,
        message: normalizedPending.message,
        frames: normalizedPending.frames,
        context: normalizedPending.context,
        crashCategory: normalizedPending.crashCategory,
        customFingerprint: normalizedPending.customFingerprint,
      }),
    );
    const ignoredIssueId = "91000000-0000-4000-8000-000000000001";
    const legacySeenAt = nowMs - 5 * 86_400_000;
    await db.prepare(
      `INSERT INTO error_issues (
        id, circle_id, project_id, fingerprint, engine, status, error_name, message, title,
        plain_title, plain_summary, ai_summary_source, culprit, sample_stack, sample_frames_json,
        sample_context_json, sample_breadcrumbs_json, occurrence_count, event_count, affected_users_count,
        first_version, latest_version, first_seen_at, last_seen_at, environment, symbolication_status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'ignored', 'NativeCrash', 'old pending', 'NativeCrash: old pending', 'NativeCrash', 'old pending', 'rule', '', '', '[]', '{}', '[]', 7, 1, 1, '0.1.0', '0.1.0', ?, ?, 'legacy-env', 'failed', ?, ?)`,
    ).bind(ignoredIssueId, CIRCLE_ID, PROJECT_ID, oldPlaceholderFp, normalizedPending.engine, legacySeenAt, legacySeenAt, legacySeenAt, legacySeenAt).run();

    const bugAEnv = buildBinaryEnvelope(
      { event_id: bugAEventId, sdk: { name: "sentry.native", version: "0.7.0" } },
      [
        {
          header: { type: "event" },
          payload: rawEventPayload,
        },
        {
          header: { type: "attachment", attachment_type: "event.minidump", filename: "bug_a.dmp" },
          payload: bugAMdmp,
        },
      ],
    );
    const bugARes = await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
      body: bugAEnv,
    });
    assert.equal(bugARes.status, 200);

    // Bug B assertion: pre-existing ignored issue was NOT touched at all!
    const ignoredAfter = await db.prepare(
      "SELECT status, last_seen_at, environment, symbolication_status, occurrence_count FROM error_issues WHERE id = ?",
    ).bind(ignoredIssueId).first();
    assert.equal(ignoredAfter.status, "ignored");
    assert.equal(ignoredAfter.last_seen_at, legacySeenAt);
    assert.equal(ignoredAfter.environment, "legacy-env");
    assert.equal(ignoredAfter.symbolication_status, "failed");
    assert.equal(ignoredAfter.occurrence_count, 7);

    // Bug A assertion: crash site is frames[0], RtlUserThreadStart stays last, culprit != ntdll.dll
    const listedBugA = await (await fetch(
      `${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues?status=open&version=3.0.0`,
      { headers: authHeaders },
    )).json();
    assert.equal(listedBugA.data.items.length, 1);
    const bugAIssue = listedBugA.data.items[0];
    assert.equal(bugAIssue.title.includes("RtlUserThreadStart"), false);
    assert.ok(bugAIssue.title.includes("CrashSite::Trigger"), `Expected CrashSite::Trigger in title, got ${bugAIssue.title}`);
    assert.equal(bugAIssue.culprit.includes("ntdll.dll"), false);
    assert.ok(bugAIssue.culprit.includes("src/gameplay/note_judge.cpp:215"), `Expected src/gameplay/note_judge.cpp:215 in culprit, got ${bugAIssue.culprit}`);

    const bugADetail = await (await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues/${bugAIssue.id}`, { headers: authHeaders })).json();
    assert.deepEqual(
      bugADetail.data.events[0].frames.map((f) => f.fn),
      ["CrashSite::Trigger", "MidCaller::Run", "RtlUserThreadStart"],
    );
    // Symbolicator enriched OS -> Windows 11.0.26100 facet
    assert.equal(bugADetail.data.facets.os[0]?.value, "Windows 11.0.26100");
    assert.equal(bugADetail.data.facets.gpu[0]?.value, "NVIDIA RTX 4080");
    assert.equal(bugADetail.data.facets.version[0]?.value, "3.0.0");

    // Verify mergeIntoOwner facet transfer: send another pending minidump (merge_owner) with version 3.0.1
    const mergeEvId = "10101010101040108010101010101011";
    const mergeEnv = buildBinaryEnvelope(
      { event_id: mergeEvId, sdk: { name: "sentry.native", version: "0.7.0" } },
      [
        {
          header: { type: "event" },
          payload: {
            event_id: mergeEvId,
            platform: "native",
            release: "3.0.1",
            contexts: { gpu: { name: "NVIDIA RTX 4090" } },
          },
        },
        {
          header: { type: "attachment", attachment_type: "event.minidump", filename: "merge.dmp" },
          payload: Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("SCENARIO_MERGE_OWNER", "utf8")]),
        },
      ],
    );
    assert.equal((await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
      body: mergeEnv,
    })).status, 200);
    const mergedDetail = await callMcp("get_issue", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: bugAIssue.id });
    assert.ok(mergedDetail.facets.version.some((v) => v.value === "3.0.1" && v.count === 1));
    assert.ok(mergedDetail.facets.gpu.some((g) => g.value === "NVIDIA RTX 4090" && g.count === 1));
    const orphanedFacets = await db.prepare(
      "SELECT COUNT(*) AS cnt FROM issue_facets WHERE NOT EXISTS (SELECT 1 FROM error_issues WHERE id = issue_facets.issue_id)",
    ).first();
    assert.equal(orphanedFacets.cnt, 0);

    // Verify shouldSplitToNewIssue facet transfer via /resymbolicate on a staged pending minidump event
    const r2Raw = await mf.getR2Bucket("CLIP_INGEST_RAW");
    const splitEvId = "10101010-1010-4010-8010-101010101012";
    const splitDmpKey = `minidumps/${PROJECT_ID}/split-test.dmp`;
    await r2Raw.put(splitDmpKey, Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("SCENARIO_SPLIT", "utf8")]));
    await db.prepare(
      `INSERT INTO error_events (
        id, issue_id, circle_id, project_id, external_id, external_revision, engine, engine_version,
        error_name, message, stack, frames_json, game_version, platform, user_agent, engine_context_json,
        breadcrumbs_json, occurrences, reporter_hash, occurred_at, received_at, os_name, os_version, gpu_name,
        has_minidump, symbolication_status, r2_minidump_key
      ) VALUES (?, ?, ?, ?, 'split-ev-1', 1, 'custom', '', 'NativeCrash', 'Minidump crash (pending symbolication)', '', '[]', '3.5.0', 'Windows', '', '{}', '[]', 1, 'rh-split', ?, ?, 'Windows', '10', 'Intel Arc A770', 1, 'pending', ?)`,
    ).bind(splitEvId, bugAIssue.id, CIRCLE_ID, PROJECT_ID, nowMs, nowMs + 1000, splitDmpKey).run();
    await db.batch([
      db.prepare("UPDATE error_issues SET occurrence_count = occurrence_count + 1, event_count = event_count + 1 WHERE id = ?").bind(bugAIssue.id),
      db.prepare("INSERT INTO issue_facets (issue_id, project_id, facet_type, facet_value, occurrence_count, last_seen_at) VALUES (?, ?, 'version', '3.5.0', 1, ?)").bind(bugAIssue.id, PROJECT_ID, nowMs),
      db.prepare("INSERT INTO issue_facets (issue_id, project_id, facet_type, facet_value, occurrence_count, last_seen_at) VALUES (?, ?, 'gpu', 'Intel Arc A770', 1, ?)").bind(bugAIssue.id, PROJECT_ID, nowMs),
      db.prepare("INSERT INTO issue_facets (issue_id, project_id, facet_type, facet_value, occurrence_count, last_seen_at) VALUES (?, ?, 'os', 'Windows 10', 1, ?)").bind(bugAIssue.id, PROJECT_ID, nowMs),
    ]);
    const resymSplitRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues/${bugAIssue.id}/resymbolicate`, {
      method: "POST",
      headers: authHeaders,
    });
    assert.equal(resymSplitRes.status, 200);
    const splitEvAfter = await db.prepare("SELECT issue_id FROM error_events WHERE id = ?").bind(splitEvId).first();
    const splitIssueId = splitEvAfter.issue_id;
    assert.notEqual(splitIssueId, bugAIssue.id);
    const splitIssueDetail = await callMcp("get_issue", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: splitIssueId });
    assert.ok(splitIssueDetail.facets.version.some((v) => v.value === "3.5.0" && v.count === 1));
    assert.ok(splitIssueDetail.facets.gpu.some((g) => g.value === "Intel Arc A770" && g.count === 1));
    const ownerAfterSplit = await callMcp("get_issue", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: bugAIssue.id });
    assert.equal(ownerAfterSplit.facets.version.some((v) => v.value === "3.5.0"), false);
    assert.equal(ownerAfterSplit.facets.gpu.some((g) => g.value === "Intel Arc A770"), false);

    // ---------------------------------------------------------
    // 2. Addendum 1 & 2: Breakpad .sym.gz streaming verify, compressed R2 store, & debug_id priority
    // ---------------------------------------------------------
    const kotoneDebugId = "feedface-1234-5678-9abc-def012345678-0";
    const kotoneNorm = kotoneDebugId.replaceAll("-", "");
    const { plainBuf: kotonePlain, gzBuf: kotoneSymGz } = makeLargeBreakpadSymGz({
      debugId: kotoneNorm.toUpperCase(),
      codeId: "1111AAAA0000",
      objectName: "os-kotone.pdb",
      primaryFn: "Kotone::RenderFrame",
    });
    assert.ok(kotonePlain.byteLength > 100 * 1024);

    // Upload >373 KiB compressed Breakpad .sym.gz via BOTH application/octet-stream AND .NET MultipartFormDataContent
    const libsentryLines = [
      "MODULE windows x86_64 82FCF8BB47DA494DB9BAA7E1C782ADF91 libsentry.windows.release.x86_64.pdb",
      "INFO CODE_ID 66ABCDEF123400 libsentry.dll",
      "FILE 0 src/sentry_core.c",
    ];
    for (let i = 0; i < 40000; i += 1) {
      libsentryLines.push(`FUNC ${(0x1000 + i * 32).toString(16)} 20 0 sentry_fn_${i}_${((i * 2654435761) >>> 0).toString(16)}`);
    }
    const libsentrySymGz = gzipSync(Buffer.from(`${libsentryLines.join("\n")}\n`, "utf8"));
    assert.ok(libsentrySymGz.byteLength > 373 * 1024, `expected >373 KiB gz, got ${libsentrySymGz.byteLength}`);

    const rawBigRes = await fetch(`${clipOrigin}/api/v1/projects/${PROJECT_ID}/symbols/dif`, {
      method: "POST",
      headers: { ...symHeaders, "Content-Type": "application/octet-stream" },
      body: libsentrySymGz,
    });
    assert.equal(rawBigRes.status, 201);
    const { data: rawBigUploaded } = await rawBigRes.json();
    assert.equal(rawBigUploaded.debugId, "82fcf8bb47da494db9baa7e1c782adf91");
    assert.equal(rawBigUploaded.sizeBytes, libsentrySymGz.byteLength);
    assert.equal(rawBigUploaded.release, "");

    const usageAfterBigFirst = await db.prepare("SELECT total_bytes FROM r2_storage_usage WHERE bucket = 'symbols'").first();

    // Idempotent re-upload via .NET MultipartFormDataContent (quoted boundary + unquoted name=file; filename=...)
    const dotnetB = "11223344-5566-7788-99aa-bbccddeeff00";
    const dotnetMultipart = Buffer.concat([
      Buffer.from(
        `--${dotnetB}\r\n`
        + `Content-Type: application/octet-stream\r\n`
        + `Content-Disposition: form-data; name=file; filename=libsentry.windows.release.x86_64.sym.gz; filename*=utf-8''libsentry.windows.release.x86_64.sym.gz\r\n\r\n`,
        "utf8",
      ),
      libsentrySymGz,
      Buffer.from(`\r\n--${dotnetB}--\r\n`, "utf8"),
    ]);
    const dotnetRes = await fetch(`${clipOrigin}/api/v1/projects/${PROJECT_ID}/symbols/dif`, {
      method: "POST",
      headers: { ...symHeaders, "Content-Type": `multipart/form-data; boundary="${dotnetB}"` },
      body: dotnetMultipart,
    });
    assert.equal(dotnetRes.status, 201);
    const { data: dotnetUploaded } = await dotnetRes.json();
    assert.equal(dotnetUploaded.id, rawBigUploaded.id);
    assert.equal(dotnetUploaded.sizeBytes, libsentrySymGz.byteLength);
    const usageAfterBigSecond = await db.prepare("SELECT total_bytes FROM r2_storage_usage WHERE bucket = 'symbols'").first();
    assert.equal(usageAfterBigSecond.total_bytes, usageAfterBigFirst.total_bytes, "Idempotent re-upload must not double-count r2_storage_usage");

    // Malformed multipart must return 400 INVALID_MULTIPART (never 500)
    const badMultipartRes = await fetch(`${clipOrigin}/api/v1/projects/${PROJECT_ID}/symbols/dif`, {
      method: "POST",
      headers: { ...symHeaders, "Content-Type": 'multipart/form-data; boundary="broken-boundary"' },
      body: "totally invalid multipart payload",
    });
    assert.equal(badMultipartRes.status, 400);
    const badMultipartJson = await badMultipartRes.json();
    assert.equal(badMultipartJson.error.code, "INVALID_MULTIPART");

    // Clean up libsentry test row so downstream rotation/quota math stays deterministic
    await db.batch([
      db.prepare("DELETE FROM debug_files WHERE id = ?").bind(rawBigUploaded.id),
      db.prepare("UPDATE r2_storage_usage SET total_bytes = MAX(0, total_bytes - ?) WHERE bucket = 'symbols'").bind(libsentrySymGz.byteLength),
    ]);

    // Upload corrupt .sym.gz -> 400 INVALID_GZIP
    const badGzForm = new FormData();
    badGzForm.append("file", new Blob([Buffer.from("NOT_GZIP_DATA")], { type: "application/gzip" }), "bad.sym.gz");
    const badGzRes = await fetch(`${clipOrigin}/api/v1/projects/${PROJECT_ID}/symbols/dif`, {
      method: "POST",
      headers: symHeaders,
      body: badGzForm,
    });
    assert.equal(badGzRes.status, 400);

    // Upload valid .sym.gz (>100 KiB uncompressed)
    const gzForm = new FormData();
    gzForm.append("file", new Blob([kotoneSymGz], { type: "application/gzip" }), "os-kotone.sym.gz");
    gzForm.append("release", "1.5.0");
    const gzUploadRes = await fetch(`${clipOrigin}/api/v1/projects/${PROJECT_ID}/symbols/dif`, {
      method: "POST",
      headers: symHeaders,
      body: gzForm,
    });
    assert.equal(gzUploadRes.status, 201);
    const { data: gzUploaded } = await gzUploadRes.json();
    assert.equal(gzUploaded.fileType, "breakpad");
    assert.equal(gzUploaded.debugId, kotoneNorm);
    assert.equal(gzUploaded.codeId, "1111aaaa0000");
    assert.equal(gzUploaded.sizeBytes, kotoneSymGz.byteLength, "size_bytes must equal compressed gzip byteLength");
    assert.ok(gzUploaded.sizeBytes < kotonePlain.byteLength);

    const storedRow = await db.prepare("SELECT r2_key, size_bytes, code_id, code_id_norm FROM debug_files WHERE id = ?").bind(gzUploaded.id).first();
    assert.equal(storedRow.size_bytes, kotoneSymGz.byteLength);
    assert.equal(storedRow.code_id, "1111aaaa0000");
    const r2StoredObj = await r2Symbols.get(storedRow.r2_key);
    assert.ok(r2StoredObj);
    const r2Bytes = Buffer.from(await r2StoredObj.arrayBuffer());
    assert.equal(r2Bytes[0], 0x1f);
    assert.equal(r2Bytes[1], 0x8b);
    assert.deepEqual(r2Bytes, kotoneSymGz, "R2 must store raw compressed .sym.gz as-is");

    // Proxy priority test: seed a NEWER symbol whose code_id_norm collides with kotoneNorm (match_priority = 1),
    // and ensure debug_id_norm = kotoneNorm (match_priority = 0) STILL wins on unified path!
    await db.prepare(
      `INSERT INTO debug_files (
        id, project_id, circle_id, debug_id, code_id, debug_id_norm, code_id_norm, file_type, arch,
        object_name, release, r2_key, size_bytes, sha256, uploaded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'breakpad', 'x86_64', 'decoy.pdb', '9.9.9', 'symbols/decoy/breakpad', 5, '00', ?)`,
    ).bind(
      "92000000-0000-4000-8000-000000000001",
      PROJECT_ID,
      CIRCLE_ID,
      "000000000000000000000000000000000",
      kotoneDebugId,
      "000000000000000000000000000000000",
      kotoneNorm,
      nowMs + 5_000_000,
    ).run();
    await r2Symbols.put("symbols/decoy/breakpad", Buffer.from("DECOY"));

    // Trigger Kotone::RenderFrame minidump whose mock reports mismatched PE code_id ("ffffffff9999")
    const kotoneEvId = "20202020202040208020202020202021";
    const kotoneEnv = buildBinaryEnvelope(
      { event_id: kotoneEvId, sdk: { name: "sentry.native", version: "0.7.0" } },
      [
        { header: { type: "event" }, payload: { event_id: kotoneEvId, platform: "native", release: "1.5.0" } },
        {
          header: { type: "attachment", attachment_type: "event.minidump", filename: "kotone.dmp" },
          payload: Buffer.concat([Buffer.from("MDMP\x93\xa7\x00\x00", "binary"), Buffer.from("SCENARIO_KOTONE_GZ", "utf8")]),
        },
      ],
    );
    assert.equal((await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
      body: kotoneEnv,
    })).status, 200);
    const kotoneSymReq = mockSym.requests.find((r) => r.scenario === "kotone_gz");
    assert.ok(kotoneSymReq);
    assert.equal(kotoneSymReq.proxyStatus, 200);
    assert.equal(kotoneSymReq.proxyContentType, "application/octet-stream");
    assert.equal(kotoneSymReq.proxyContentEncoding, null, "Proxy response must not set Content-Encoding header");
    assert.deepEqual(kotoneSymReq.proxyRawHead, [0x1f, 0x8b]);

    const kotoneIssues = await (await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues?version=1.5.0`, { headers: authHeaders })).json();
    assert.equal(kotoneIssues.data.items.length, 1);
    assert.equal(kotoneIssues.data.items[0].symbolicationStatus, "symbolized");

    // Non-minidump /symbolicate path reverses correctly so frames[0] is crash leaf
    const symDirectEvId = "30303030303040308030303030303031";
    const symDirectEnv = buildBinaryEnvelope(
      { event_id: symDirectEvId, sdk: { name: "sentry.native", version: "0.7.0" } },
      [
        {
          header: { type: "event" },
          payload: {
            event_id: symDirectEvId,
            platform: "native",
            release: "1.5.0",
            exception: {
              values: [{
                type: "NativeSignal",
                value: "SIGSEGV",
                stacktrace: {
                  frames: [
                    { instruction_addr: "0x7ff600001000", package: "os-kotone.exe", in_app: true },
                    { instruction_addr: "0x7ff600009010", package: "os-kotone.exe", in_app: true },
                  ],
                },
              }],
            },
            threads: {
              values: [{
                id: 1,
                crashed: true,
                stacktrace: {
                  frames: [
                    { instruction_addr: "0x7ff600001000", package: "os-kotone.exe", in_app: true },
                    { instruction_addr: "0x7ff600009010", package: "os-kotone.exe", in_app: true },
                  ],
                },
              }],
            },
            debug_meta: {
              images: [{ type: "pe", debug_id: kotoneDebugId, code_file: "os-kotone.exe", image_addr: "0x7ff600000000", image_size: 4096 }],
            },
          },
        },
      ],
    );
    assert.equal((await fetch(`${clipOrigin}/api/${PROJECT_ID}/envelope/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
      body: symDirectEnv,
    })).status, 200);
    const symDirectListed = await callMcp("list_issues", { circleId: CIRCLE_ID, projectId: PROJECT_ID, query: "NativeSignal" });
    assert.equal(symDirectListed.items.length, 1);
    const symDirectDetail = await callMcp("get_issue", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: symDirectListed.items[0].id });
    assert.equal(symDirectDetail.events[0].frames[0].fn, "CrashLeaf::DirectSymbolicate");

    // ---------------------------------------------------------
    // 3. Wave 3(a) & 3(b): 25 events (>20 MAX_EVENTS_PER_ISSUE), 32-value cap, & advanced search
    // ---------------------------------------------------------
    for (let i = 0; i < 25; i += 1) {
      const releaseVer = i < 5 ? "4.0.0" : i < 15 ? "4.1.0" : "4.2.0";
      const isWin = i < 15;
      const evId = `4040404040404040804040404040${String(i).padStart(4, "0")}`;
      const res = await fetch(`${clipOrigin}/api/${PROJECT_ID}/store/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
        body: JSON.stringify({
          event_id: evId,
          release: releaseVer,
          environment: "production",
          tags: { engine: "godot", map_id: "town_01", stage_mode: "arcade_hard" },
          contexts: {
            os: isWin ? { name: "Windows", version: "11" } : { name: "macOS", version: "15" },
            gpu: { name: isWin ? "NVIDIA RTX 4070" : "Apple M3" },
          },
          exception: {
            values: [{ type: "BeatSyncError", value: "Clock drift detected" }],
          },
        }),
      });
      assert.equal(res.status, 200);
    }
    const beatListed = await callMcp("list_issues", { circleId: CIRCLE_ID, projectId: PROJECT_ID, query: "BeatSyncError" });
    assert.equal(beatListed.items.length, 1);
    const facetIssueId = beatListed.items[0].id;

    const retainedCount = await db.prepare("SELECT COUNT(*) AS cnt FROM error_events WHERE issue_id = ?").bind(facetIssueId).first();
    assert.equal(retainedCount.cnt, 20, "MAX_EVENTS_PER_ISSUE = 20 must remain intact");
    const retained400 = await db.prepare("SELECT COUNT(*) AS cnt FROM error_events WHERE issue_id = ? AND game_version = '4.0.0'").bind(facetIssueId).first();
    assert.equal(retained400.cnt, 0, "4.0.0 events should have been trimmed past 20 events");

    const facetDetail = await callMcp("get_issue", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: facetIssueId });
    assert.deepEqual(facetDetail.facets.os, [
      { value: "Windows 11", count: 15 },
      { value: "macOS 15", count: 10 },
    ]);
    assert.deepEqual(facetDetail.facets.version, [
      { value: "4.2.0", count: 10 },
      { value: "4.1.0", count: 10 },
      { value: "4.0.0", count: 5 },
    ]);
    assert.deepEqual(facetDetail.facets.gpu, [
      { value: "NVIDIA RTX 4070", count: 15 },
      { value: "Apple M3", count: 10 },
    ]);

    // 32-value cardinality cap check
    for (let i = 0; i < 35; i += 1) {
      const evId = `5050505050504050805050505050${String(i).padStart(4, "0")}`;
      const res = await fetch(`${clipOrigin}/api/${PROJECT_ID}/store/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
        body: JSON.stringify({
          event_id: evId,
          release: "4.9.0",
          contexts: { gpu: { name: `CardCap-${String(i).padStart(2, "0")}` } },
          exception: { values: [{ type: "ShaderWarn", value: "Compile slow" }] },
        }),
      });
      assert.equal(res.status, 200);
    }
    const shaderListed = await callMcp("list_issues", { circleId: CIRCLE_ID, projectId: PROJECT_ID, query: "ShaderWarn" });
    assert.equal(shaderListed.items.length, 1);
    const capIssueId = shaderListed.items[0].id;
    const gpuFacetRows = await db.prepare(
      "SELECT COUNT(*) AS cnt FROM issue_facets WHERE issue_id = ? AND facet_type = 'gpu'",
    ).bind(capIssueId).first();
    assert.equal(gpuFacetRows.cnt, 32, "Per-issue per-type facet cap must stop at 32 unique values");

    // Re-hitting an existing value inside the 32 set must still increment
    await fetch(`${clipOrigin}/api/${PROJECT_ID}/store/`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}` },
      body: JSON.stringify({
        event_id: "50505050505040508050505050509999",
        release: "4.9.0",
        contexts: { gpu: { name: "CardCap-00" } },
        exception: { values: [{ type: "ShaderWarn", value: "Compile slow" }] },
      }),
    });
    const cap0Row = await db.prepare(
      "SELECT occurrence_count FROM issue_facets WHERE issue_id = ? AND facet_type = 'gpu' AND facet_value = 'CardCap-00'",
    ).bind(capIssueId).first();
    assert.equal(cap0Row.occurrence_count, 2);

    // Search filters: version (including trimmed 4.0.0!), os, gpu, tag exact & substring
    const byVersion = await (await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues?version=4.0.0`, { headers: authHeaders })).json();
    assert.equal(byVersion.data.items.some((i) => i.id === facetIssueId), true);
    const byOs = await (await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/issues?os=windows`, { headers: authHeaders })).json();
    assert.equal(byOs.data.items.some((i) => i.id === facetIssueId), true);
    const byGpu = await callMcp("list_issues", { circleId: CIRCLE_ID, projectId: PROJECT_ID, gpu: "RTX 4070" });
    assert.equal(byGpu.items.some((i) => i.id === facetIssueId), true);
    const byTagExact = await callMcp("list_issues", { circleId: CIRCLE_ID, projectId: PROJECT_ID, tag: "map_id:town_01" });
    assert.equal(byTagExact.items.length, 1);
    assert.equal(byTagExact.items[0].id, facetIssueId);
    const byTagSub = await callMcp("list_issues", { circleId: CIRCLE_ID, projectId: PROJECT_ID, tag: "arcade_hard" });
    assert.equal(byTagSub.items.length, 1);
    const byTagMiss = await callMcp("list_issues", { circleId: CIRCLE_ID, projectId: PROJECT_ID, tag: "map_id:forest_02" });
    assert.equal(byTagMiss.items.length, 0);

    // ---------------------------------------------------------
    // 4. Wave 3(c): POST /account/deletions & 180d stale open issue cleanup
    // ---------------------------------------------------------
    assert.equal((await fetch(`${clipOrigin}/account/deletions`, { method: "POST" })).status, 404);
    assert.equal(
      (await clipHub.fetch("https://clip.internal/account/deletions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "work.deleted", circleId: CIRCLE_ID, workId: null, occurredAt: nowMs }),
      })).status,
      422,
    );

    // Seed full work data on PROJECT_B_ID
    const dsnB = await callMcp("get_dsn_setup", { circleId: CIRCLE_ID, projectId: PROJECT_B_ID });
    const publicKeyB = new URL(dsnB.dsn).username;
    await fetch(`${clipOrigin}/api/${PROJECT_B_ID}/store/`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKeyB}` },
      body: JSON.stringify({
        event_id: "60606060606040608060606060606001",
        release: "1.0.0",
        contexts: { os: { name: "Windows", version: "11" } },
        exception: { values: [{ type: "DelTest", value: "Delete me" }] },
        threads: { values: [{ id: 1, crashed: true, stacktrace: { frames: [{ filename: "a.cpp", lineno: 1 }] } }] },
      }),
    });
    const bSymForm = new FormData();
    bSymForm.append("file", new Blob([kotoneSymGz], { type: "application/gzip" }), "b.sym.gz");
    const bSymUp = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_B_ID}/symbols/dif`, {
      method: "POST",
      headers: authHeaders,
      body: bSymForm,
    });
    assert.equal(bSymUp.status, 201);

    // Circle mismatch -> 409
    assert.equal(
      (await clipHub.fetch("https://clip.internal/account/deletions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "work.deleted", circleId: CIRCLE_DEL_ID, workId: PROJECT_B_ID, occurredAt: nowMs }),
      })).status,
      409,
    );

    // work.deleted -> 200 { data: { deleted: true } } & all PROJECT_B_ID tables purged
    const workDelRes = await clipHub.fetch("https://clip.internal/account/deletions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "work.deleted", circleId: CIRCLE_ID, workId: PROJECT_B_ID, occurredAt: nowMs }),
    });
    assert.equal(workDelRes.status, 200);
    assert.deepEqual(await workDelRes.json(), { data: { deleted: true } });

    for (const tbl of ["error_issues", "error_events", "issue_facets", "debug_files", "project_keys", "project_settings"]) {
      const cntRow = await db.prepare(`SELECT COUNT(*) AS cnt FROM ${tbl} WHERE project_id = ?`).bind(PROJECT_B_ID).first();
      assert.equal(cntRow.cnt, 0, `${tbl} must be empty after work.deleted`);
    }
    const queuedForB = await db.prepare("SELECT COUNT(*) AS cnt FROM r2_deletion_queue WHERE r2_key LIKE ?").bind(`%/${PROJECT_B_ID}/%`).first();
    assert.ok(queuedForB.cnt >= 1, "R2 keys must be enqueued in r2_deletion_queue");

    // Idempotent repeat call
    const workDelRepeat = await clipHub.fetch("https://clip.internal/account/deletions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "work.deleted", circleId: CIRCLE_ID, workId: PROJECT_B_ID, occurredAt: nowMs }),
    });
    assert.equal(workDelRepeat.status, 200);
    assert.deepEqual(await workDelRepeat.json(), { data: { deleted: true } });

    // circle.deleted on disposable circle
    await db.prepare(
      "INSERT INTO project_settings (project_id, circle_id, enabled, ingest_token_enc, ingest_token_digest, ingest_token_hint, token_rotated_at, created_at, updated_at) VALUES (?, ?, 1, 'e', 'd2', '0000', ?, ?, ?)",
    ).bind(PROJECT_DEL_ID, CIRCLE_DEL_ID, nowMs, nowMs, nowMs).run();
    await db.prepare(
      "INSERT INTO symbol_upload_chunks (project_id, sha1, r2_key, size_bytes, uploaded_at) VALUES (?, '0123456789abcdef0123456789abcdef01234567', ?, 128, ?)",
    ).bind(CIRCLE_DEL_ID, `chunks/${CIRCLE_DEL_ID}/01`, nowMs).run();

    const circleDelRes = await clipHub.fetch("https://clip.internal/account/deletions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "circle.deleted", circleId: CIRCLE_DEL_ID, workId: null, occurredAt: nowMs }),
    });
    assert.equal(circleDelRes.status, 200);
    assert.equal((await db.prepare("SELECT COUNT(*) AS cnt FROM project_settings WHERE circle_id = ?").bind(CIRCLE_DEL_ID).first()).cnt, 0);
    assert.equal((await db.prepare("SELECT COUNT(*) AS cnt FROM symbol_upload_chunks WHERE project_id = ?").bind(CIRCLE_DEL_ID).first()).cnt, 0);

    // 180d stale open cleanup via runScheduledCleanup
    const cleanupMod = await importTs("worker/core/scheduled-cleanup.ts");
    const staleOpenId = "93000000-0000-4000-8000-000000000001";
    const freshOpenId = "93000000-0000-4000-8000-000000000002";
    const staleAt = nowMs - 200 * 86_400_000;
    const recentAt = nowMs - 100 * 86_400_000;
    for (const [id, fp, ts] of [[staleOpenId, "stale-fp", staleAt], [freshOpenId, "fresh-fp", recentAt]]) {
      await db.prepare(
        `INSERT INTO error_issues (
          id, circle_id, project_id, fingerprint, engine, status, error_name, message, title,
          plain_title, plain_summary, ai_summary_source, culprit, sample_stack, sample_frames_json,
          sample_context_json, sample_breadcrumbs_json, occurrence_count, event_count, affected_users_count,
          first_version, latest_version, first_seen_at, last_seen_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'custom', 'open', 'Stale', 'm', 't', 'pt', 'ps', 'rule', '', '', '[]', '{}', '[]', 1, 1, 1, '1.0', '1.0', ?, ?, ?, ?)`,
      ).bind(id, CIRCLE_ID, PROJECT_ID, fp, ts, ts, ts, ts).run();
      await db.prepare(
        "INSERT INTO issue_facets (issue_id, project_id, facet_type, facet_value, occurrence_count, last_seen_at) VALUES (?, ?, 'os', 'Windows 10', 1, ?)",
      ).bind(id, PROJECT_ID, ts).run();
    }
    await db.prepare(
      `INSERT INTO error_events (
        id, issue_id, circle_id, project_id, external_id, external_revision, engine, engine_version,
        error_name, message, stack, frames_json, game_version, platform, user_agent, engine_context_json,
        breadcrumbs_json, occurrences, reporter_hash, occurred_at, received_at, r2_event_key, r2_event_bytes
      ) VALUES ('93000000-0000-4000-8000-000000000099', ?, ?, ?, 'stale-ev-1', 1, 'custom', '', 'Stale', 'm', '', '[]', '1.0', 'win', '', '{}', '[]', 1, 'rh', ?, ?, ?, 64)`,
    ).bind(staleOpenId, CIRCLE_ID, PROJECT_ID, staleAt, staleAt, `events/${PROJECT_ID}/stale.json`).run();

    await cleanupMod.runScheduledCleanup({
      DB: db,
      CLIP_INGEST_RAW: await mf.getR2Bucket("CLIP_INGEST_RAW"),
      CLIP_EVENTS: r2Events,
      CLIP_SYMBOLS: r2Symbols,
    });
    assert.equal((await db.prepare("SELECT COUNT(*) AS cnt FROM error_issues WHERE id = ?").bind(staleOpenId).first()).cnt, 0);
    assert.equal((await db.prepare("SELECT COUNT(*) AS cnt FROM issue_facets WHERE issue_id = ?").bind(staleOpenId).first()).cnt, 0);
    assert.equal((await db.prepare("SELECT COUNT(*) AS cnt FROM error_issues WHERE id = ?").bind(freshOpenId).first()).cnt, 1);

    await rm(tmpDir, { recursive: true, force: true });
  } finally {
    await mf?.dispose();
    await mockSym.close();
  }
});

test("Wave 3 Rotation & Idempotency (Miniflare): old releases evicted before release='' SDK symbols, global guard, duplicate 201", { timeout: 120000 }, async () => {
  const migrationsDir = resolve(repo, "database/migrations");
  const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const migrationMap = new Map(
    await Promise.all(migrationFiles.map(async (f) => [f, await readFile(resolve(migrationsDir, f), "utf8")])),
  );

  // Use padded unique Breakpad .sym.gz payloads with predictable compressed byte sizes
  const makeSizedSymGz = (debugId, label, extraUniqueChars) => {
    const body = [
      `MODULE windows x86_64 ${debugId} ${label}.pdb`,
      "INFO CODE_ID ABCD12340000",
      "FILE 0 a.cpp",
      ...Array.from({ length: extraUniqueChars }, (_, i) => `FUNC ${(0x2000 + i * 16).toString(16)} 8 0 F_${label}_${i}_${createHash("md5").update(`${label}:${i}`).digest("hex")}`),
    ].join("\n");
    return gzipSync(Buffer.from(body, "utf8"));
  };

  const sdkGz = makeSizedSymGz("A11111111111111111111111111111110", "libsentry", 20);
  const rel1Gz = makeSizedSymGz("B22222222222222222222222222222220", "rel1", 25);
  const rel2Gz = makeSizedSymGz("C33333333333333333333333333333330", "rel2", 25);
  const rel3Gz = makeSizedSymGz("D44444444444444444444444444444440", "rel3", 25);
  const bigRel4Gz = makeSizedSymGz("E55555555555555555555555555555550", "rel4big", 75);
  const sameRelAGz = makeSizedSymGz("F66666666666666666666666666666660", "sameA", 65);
  const sameRelBGz = makeSizedSymGz("077777777777777777777777777777770", "sameB", 65);

  const projectCap = sdkGz.byteLength + rel1Gz.byteLength + rel2Gz.byteLength + 64;
  assert.ok(sdkGz.byteLength + rel1Gz.byteLength + rel2Gz.byteLength <= projectCap);
  assert.ok(sdkGz.byteLength + rel1Gz.byteLength + rel2Gz.byteLength + rel3Gz.byteLength > projectCap);
  assert.ok(sdkGz.byteLength + bigRel4Gz.byteLength > projectCap, "bigRel4 must require falling back to evict release='' SDK");
  assert.ok(bigRel4Gz.byteLength <= projectCap);
  assert.ok(sameRelAGz.byteLength + sameRelBGz.byteLength > projectCap);
  const globalCap = projectCap + 600;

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
          d1Databases: { DB: "clip-rot-db" },
          r2Buckets: {
            CLIP_INGEST_RAW: "clip-rot-raw",
            CLIP_EVENTS: "clip-rot-events",
            CLIP_SYMBOLS: "clip-rot-symbols",
          },
          ratelimits: { SYMBOL_UPLOAD_LIMITER: { namespace_id: "7001", simple: { limit: 1000, period: 60 } } },
          bindings: {
            APP_ORIGIN: "https://clip.releasekit.example.com",
            ACCOUNT_ORIGIN: "https://account.releasekit.example.com",
            SSO_CLIENT_ID: "clip",
            SESSION_TTL_DAYS: "30",
            TOKEN_ENCRYPTION_KEY,
            SERVICE_EMERGENCY_STOP: "false",
            CLIP_PROJECT_SYMBOLS_MAX_BYTES: String(projectCap),
            CLIP_MAX_SYMBOLS_BYTES: String(globalCap),
          },
        },
      ],
    });

    const mfUrl = await mf.ready;
    const accountOrigin = await seedAccount(mf, SESSION_TOKEN, [PROJECT_ID, PROJECT_B_ID]);
    const clipOrigin = `http://localhost:${mfUrl.port}`;
    const db = await mf.getD1Database("DB");
    const r2Symbols = await mf.getR2Bucket("CLIP_SYMBOLS");

    for (const file of migrationFiles) {
      await runMigrationSql(db, migrationMap.get(file));
    }
    const nowMs = Date.now();
    await db.prepare(
      "INSERT INTO project_settings (project_id, circle_id, enabled, ingest_token_enc, ingest_token_digest, ingest_token_hint, token_rotated_at, created_at, updated_at) VALUES (?, ?, 1, 'e', 'd', '0000', ?, ?, ?)",
    ).bind(PROJECT_ID, CIRCLE_ID, nowMs, nowMs, nowMs).run();

    const authHeaders = { Cookie: `__Host-account_session=${SESSION_TOKEN}`, Origin: accountOrigin };

    async function uploadDif(buf, filename, release, extraQuery = "") {
      const form = new FormData();
      form.append("file", new Blob([buf], { type: "application/gzip" }), filename);
      if (release !== undefined) form.append("release", release);
      return fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/symbols/dif${extraQuery}`, {
        method: "POST",
        headers: authHeaders,
        body: form,
      });
    }

    // 1. Upload shared SDK symbol (release = '') oldest, then v1.0.0 and v1.1.0
    assert.equal((await uploadDif(sdkGz, "libsentry.sym.gz", "")).status, 201);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal((await uploadDif(rel1Gz, "rel1.sym.gz", "1.0.0")).status, 201);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal((await uploadDif(rel2Gz, "rel2.sym.gz", "1.1.0")).status, 201);

    const usageBeforeDup = await db.prepare("SELECT total_bytes FROM r2_storage_usage WHERE bucket = 'symbols'").first();
    const expectedSum = sdkGz.byteLength + rel1Gz.byteLength + rel2Gz.byteLength;
    assert.equal(usageBeforeDup.total_bytes, expectedSum);

    // 2. Duplicate upload on newest release rel2 (exact + hyphen/uppercase debugId) -> HTTP 201, NO double-counting!
    // Re-uploading rel2 keeps rel1 (1.0.0) as the oldest versioned release for step 3.
    const dupRes = await uploadDif(rel2Gz, "rel2.sym.gz", "1.1.0");
    assert.equal(dupRes.status, 201);
    const dupHyphenRes = await uploadDif(
      rel2Gz,
      "rel2.sym.gz",
      "1.1.0",
      "?debugId=c3333333-3333-3333-3333-333333333333-0",
    );
    assert.equal(dupHyphenRes.status, 201);
    const usageAfterDup = await db.prepare("SELECT total_bytes FROM r2_storage_usage WHERE bucket = 'symbols'").first();
    assert.equal(usageAfterDup.total_bytes, expectedSum, "Duplicate upload must not double-count r2_storage_usage");
    const rel2Rows = await db.prepare("SELECT COUNT(*) AS cnt FROM debug_files WHERE debug_id_norm = ?").bind("c33333333333333333333333333333330").first();
    assert.equal(rel2Rows.cnt, 1);

    // 3. Upload v2.0.0 -> must evict old versioned release 1.0.0 (rel1), while KEEPING release='' (libsentry) even though libsentry is older!
    assert.equal((await uploadDif(rel3Gz, "rel3.sym.gz", "2.0.0")).status, 201);
    const remainingReleases = (await db.prepare("SELECT object_name, release FROM debug_files WHERE project_id = ?").bind(PROJECT_ID).all()).results;
    assert.equal(remainingReleases.some((r) => r.object_name === "rel1.pdb"), false, "Oldest versioned release 1.0.0 must be evicted");
    assert.equal(remainingReleases.some((r) => r.object_name === "libsentry.pdb"), true, "release='' shared SDK symbol must be protected");
    assert.equal(remainingReleases.some((r) => r.object_name === "rel3.pdb"), true);
    assert.equal(await r2Symbols.get(`symbols/${PROJECT_ID}/difs/b22222222222222222222222222222220/breakpad`), null);

    // 4. Upload bigRel4 (release='3.0.0') needing ALL old releases evicted AND finally falling back to evict libsentry (release='')
    assert.equal((await uploadDif(bigRel4Gz, "rel4big.sym.gz", "3.0.0")).status, 201);
    const afterFallback = (await db.prepare("SELECT object_name FROM debug_files WHERE project_id = ?").bind(PROJECT_ID).all()).results;
    assert.deepEqual(afterFallback.map((r) => r.object_name), ["rel4big.pdb"]);

    // 5. Same-release overflow without other releases -> 413 SYMBOL_QUOTA_EXCEEDED and existing 4.0.0 preserved
    assert.equal((await uploadDif(sameRelAGz, "sameA.sym.gz", "4.0.0")).status, 201); // evicts rel4big
    const sameRelReject = await uploadDif(sameRelBGz, "sameB.sym.gz", "4.0.0");
    assert.equal(sameRelReject.status, 413);
    assert.equal((await sameRelReject.json()).error.code, "SYMBOL_QUOTA_EXCEEDED");
    assert.equal(
      (await db.prepare("SELECT COUNT(*) AS cnt FROM debug_files WHERE project_id = ? AND object_name = 'sameA.pdb'").bind(PROJECT_ID).first()).cnt,
      1,
    );

    // 6. Global 2 GiB guard -> set global usage near globalCap and upload bigRel4 (> sameRelA) to trigger 413 SYMBOL_STORAGE_FULL without evicting sameA
    assert.ok(bigRel4Gz.byteLength > sameRelAGz.byteLength + 10);
    await db.prepare("UPDATE r2_storage_usage SET total_bytes = ? WHERE bucket = 'symbols'").bind(globalCap - 10).run();
    const globalReject = await uploadDif(bigRel4Gz, "rel4_global.sym.gz", "5.0.0");
    assert.equal(globalReject.status, 413);
    assert.equal((await globalReject.json()).error.code, "SYMBOL_STORAGE_FULL");
    assert.equal(
      (await db.prepare("SELECT COUNT(*) AS cnt FROM debug_files WHERE project_id = ? AND object_name = 'sameA.pdb'").bind(PROJECT_ID).first()).cnt,
      1,
      "Global limit rejection must not evict existing project symbols",
    );
  } finally {
    await mf?.dispose();
  }
});

test("Weekly Security Integration (Miniflare): workScoped, store/bomb limits, pre-decompress limiter, revocable clip_sym_, Account session revocation", { timeout: 180000 }, async () => {
  const migrationsDir = resolve(repo, "database/migrations");
  const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const migrationMap = new Map(
    await Promise.all(migrationFiles.map(async (f) => [f, await readFile(resolve(migrationsDir, f), "utf8")])),
  );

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
          d1Databases: { DB: "clip-sec-db" },
          r2Buckets: {
            CLIP_INGEST_RAW: "clip-sec-raw",
            CLIP_EVENTS: "clip-sec-events",
            CLIP_SYMBOLS: "clip-sec-symbols",
          },
          ratelimits: {
            SSO_IP_LIMITER: { namespace_id: "8001", simple: { limit: 1000, period: 60 } },
            SSO_TOTAL_LIMITER: { namespace_id: "8002", simple: { limit: 1000, period: 60 } },
            INGEST_IP_LIMITER: { namespace_id: "8003", simple: { limit: 1000, period: 60 } },
            INGEST_CONNECTOR_LIMITER: { namespace_id: "8004", simple: { limit: 2, period: 60 } },
            INGEST_GLOBAL_LIMITER: { namespace_id: "8005", simple: { limit: 1000, period: 60 } },
            INGEST_SESSION_LIMITER: { namespace_id: "8006", simple: { limit: 1000, period: 60 } },
            SYMBOL_UPLOAD_LIMITER: { namespace_id: "8007", simple: { limit: 1000, period: 60 } },
          },
          bindings: {
            APP_ORIGIN: "https://clip.releasekit.example.com",
            ACCOUNT_ORIGIN: "https://account.releasekit.example.com",
            SSO_CLIENT_ID: "clip",
            SESSION_TTL_DAYS: "30",
            TOKEN_ENCRYPTION_KEY,
            SERVICE_EMERGENCY_STOP: "false",
          },
        },
      ],
    });

    const mfUrl = await mf.ready;
    const clipOrigin = `http://localhost:${mfUrl.port}`;
    const db = await mf.getD1Database("DB");
    const r2Symbols = await mf.getR2Bucket("CLIP_SYMBOLS");
    const { CLIP_HUB: clipHub } = await mf.getBindings("releasekit-account");

    for (const file of migrationFiles) {
      await runMigrationSql(db, migrationMap.get(file));
    }

    const nowMs = Date.now();
    const accountDb = await mf.getD1Database("DB", "releasekit-account");
    const sessionAToken = "sec-session-a-token-value-1234567890";
    const accountOrigin = await seedAccount(mf, sessionAToken, [PROJECT_ID, PROJECT_B_ID]);
    const sessionBId = "88888888-8888-4888-8888-888888888882";
    const sessionBToken = "sec-session-b-token-value-1234567890";

    await accountDb.prepare(
      `INSERT INTO sessions (id, token_hash, user_id, device_name, user_agent, created_at, last_used_at, expires_at, absolute_expires_at)
       VALUES (?, ?, ?, 'second device', 'test', ?, ?, ?, ?)`,
    ).bind(sessionBId, sha256Base64Url(sessionBToken), USER_ID, nowMs, nowMs, nowMs + 86_400_000, nowMs + 86_400_000).run();

    // 1. AccountHubInternalApi accepts workScoped: true on circles
    const scopedHubAuth = {
      account: { id: USER_ID, email: "creator@example.com", displayName: "Sec Tester", avatarUrl: null, theme: "dark" },
      circles: [
        {
          id: CIRCLE_ID,
          name: "テストサークル",
          role: "integration",
          permissions: ["clip.view", "clip.manage"],
          workScoped: true,
          works: [
            { id: PROJECT_ID, name: "os-kotone" },
            { id: PROJECT_B_ID, name: "rate-limit-target" },
          ],
        },
      ],
    };
    async function callHub(name, input) {
      const res = await clipHub.fetch("https://clip.internal/tools/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authorization: scopedHubAuth, name, input }),
      });
      const json = await res.json();
      assert.equal(res.status, 200, JSON.stringify(json));
      return json.data;
    }

    const dsnOut = await callHub("get_dsn_setup", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
    const publicKey = new URL(dsnOut.dsn).username;
    const dsnOutB = await callHub("get_dsn_setup", { circleId: CIRCLE_ID, projectId: PROJECT_B_ID });
    const publicKeyB = new URL(dsnOutB.dsn).username;

    // 2. Fix #1: compressed sentry_store >1 MiB decompressed must return 413 PAYLOAD_TOO_LARGE
    const over1MibStore = gzipSync(Buffer.from(JSON.stringify({ message: "a".repeat(1024 * 1024 + 4096) }), "utf8"));
    assert.ok(over1MibStore.byteLength < 64 * 1024);
    const store413 = await fetch(`${clipOrigin}/api/${PROJECT_ID}/store/?sentry_key=${publicKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
      body: over1MibStore,
    });
    assert.equal(store413.status, 413);
    assert.equal(store413.headers.get("X-Sentry-Error"), "PAYLOAD_TOO_LARGE");

    // Pre-decompression connector rate limit check on live Miniflare (PROJECT_B_ID limit = 2/60s)
    for (let i = 0; i < 2; i += 1) {
      const okStore = await fetch(`${clipOrigin}/api/${PROJECT_B_ID}/store/?sentry_key=${publicKeyB}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_id: `b000000000004000800000000000000${i}`, message: `warm-${i}` }),
      });
      assert.equal(okStore.status, 200);
    }
    const store429BeforeDecompress = await fetch(`${clipOrigin}/api/${PROJECT_B_ID}/store/?sentry_key=${publicKeyB}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
      body: new Uint8Array([0xff, 0x00, 0x01]),
    });
    assert.equal(store429BeforeDecompress.status, 429);
    assert.equal(store429BeforeDecompress.headers.get("X-Sentry-Rate-Limits"), "60:default");

    const bigInvalidGzip = new Uint8Array(70 * 1024);
    bigInvalidGzip.fill(0xff);
    const bigEnvelope429 = await fetch(`${clipOrigin}/api/${PROJECT_B_ID}/envelope/?sentry_key=${publicKeyB}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "Content-Encoding": "gzip",
      },
      body: bigInvalidGzip,
    });
    assert.equal(bigEnvelope429.status, 429);
    assert.equal(bigEnvelope429.headers.get("X-Sentry-Rate-Limits"), "60:default");

    const smallSessEnv = buildBinaryEnvelope(
      { event_id: "b1111111111140008000000000000001" },
      [{ header: { type: "session" }, payload: { sid: "b1111111111140008000000000000001", status: "ok", attrs: { release: "1.0.0", environment: "production" } } }],
    );
    const sessAllowed = await fetch(`${clipOrigin}/api/${PROJECT_B_ID}/envelope/?sentry_key=${publicKeyB}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: smallSessEnv,
    });
    assert.equal(sessAllowed.status, 200, "Small session-only envelope must remain isolated from INGEST_CONNECTOR_LIMITER");

    // 3. Fix #2: 260 MiB .sym.gz bomb rejected on live HTTP upload with 413 DEBUG_FILE_TOO_LARGE
    const authHeadersA = { Cookie: `__Host-account_session=${sessionAToken}`, Origin: accountOrigin };
    const tokenRes1 = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/symbols/upload-token`, {
      method: "POST",
      headers: authHeadersA,
    });
    assert.equal(tokenRes1.status, 201);
    const tok1 = (await tokenRes1.json()).data.token;
    assert.equal(tok1.slice("clip_sym_".length).split(".").length, 5);

    const bombHeader = Buffer.from(
      "MODULE windows x86_64 BBBB11112222333344445555666677770 bomb.pdb\nINFO CODE_ID 112233445566 bomb.exe\n",
      "utf8",
    );
    const bombGz = gzipSync(Buffer.concat([bombHeader, Buffer.alloc(257 * 1024 * 1024, 0)]));
    const bombForm = new FormData();
    bombForm.append("file", new Blob([bombGz], { type: "application/gzip" }), "bomb.sym.gz");
    const bombUpload = await fetch(`${clipOrigin}/api/v1/projects/${PROJECT_ID}/symbols/dif`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tok1}` },
      body: bombForm,
    });
    assert.equal(bombUpload.status, 413);
    assert.equal((await bombUpload.json()).error.code, "DEBUG_FILE_TOO_LARGE");
    assert.equal((await db.prepare("SELECT COUNT(*) AS cnt FROM debug_files WHERE project_id = ?").bind(PROJECT_ID).first()).cnt, 0);
    assert.equal(await r2Symbols.get(`symbols/${PROJECT_ID}/difs/bbbb11112222333344445555666677770/breakpad`), null);

    // 4. Fix #3: clip_sym_ token valid initially, revoked by rotate, disabled project, and deletion
    const validSymGz = gzipSync(Buffer.from(
      "MODULE windows x86_64 CCCC11112222333344445555666677770 valid.pdb\nINFO CODE_ID AABBCCDD1122 valid.exe\n",
      "utf8",
    ));
    async function uploadWithToken(token) {
      const form = new FormData();
      form.append("file", new Blob([validSymGz], { type: "application/gzip" }), "valid.sym.gz");
      return fetch(`${clipOrigin}/api/v1/projects/${PROJECT_ID}/symbols/dif`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
    }
    assert.equal((await uploadWithToken(tok1)).status, 201);
    assert.equal(
      (await fetch(`${clipOrigin}/api/0/organizations/${CIRCLE_ID}/chunk-upload/`, {
        headers: { Authorization: `Bearer ${tok1}` },
      })).status,
      200,
    );

    // Tampered tokenRotatedAt -> 403 UPLOAD_TOKEN_FORBIDDEN; legacy 4-part -> 401 UPLOAD_TOKEN_INVALID
    const parts = tok1.slice("clip_sym_".length).split(".");
    const tamperedTok = `clip_sym_${parts[0]}.${parts[1]}.${parts[2]}.${Number(parts[3]) + 1}.${parts[4]}`;
    assert.equal((await uploadWithToken(tamperedTok)).status, 403);
    const legacy4PartTok = `clip_sym_${parts[0]}.${parts[1]}.${parts[2]}.${parts[4]}`;
    assert.equal((await uploadWithToken(legacy4PartTok)).status, 401);

    // Rotate ingest token -> tok1 immediately returns 401 UPLOAD_TOKEN_REVOKED
    const rotRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/token/rotate`, {
      method: "POST",
      headers: authHeadersA,
    });
    assert.equal(rotRes.status, 200);
    const revokedAfterRotate = await uploadWithToken(tok1);
    assert.equal(revokedAfterRotate.status, 401);
    assert.equal((await revokedAfterRotate.json()).error.code, "UPLOAD_TOKEN_REVOKED");

    // Issue new token via MCP (create_symbol_upload_token) -> works
    const mcpTok = (await callHub("create_symbol_upload_token", { circleId: CIRCLE_ID, projectId: PROJECT_ID })).token;
    assert.equal((await uploadWithToken(mcpTok)).status, 201);

    // Disable project -> mcpTok immediately returns 401 UPLOAD_TOKEN_REVOKED
    const disableRes = await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/setup`, {
      method: "PATCH",
      headers: { ...authHeadersA, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);
    const revokedWhileDisabled = await uploadWithToken(mcpTok);
    assert.equal(revokedWhileDisabled.status, 401);
    assert.equal((await revokedWhileDisabled.json()).error.code, "UPLOAD_TOKEN_REVOKED");

    // Re-enable -> mcpTok works again until work deletion
    await fetch(`${accountOrigin}/api/v1/clip/projects/${PROJECT_ID}/setup`, {
      method: "PATCH",
      headers: { ...authHeadersA, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal((await uploadWithToken(mcpTok)).status, 201);

    // Delete work via Account Hub -> mcpTok returns 401 UPLOAD_TOKEN_REVOKED
    const delWorkRes = await clipHub.fetch("https://clip.internal/account/deletions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "work.deleted", circleId: CIRCLE_ID, workId: PROJECT_ID, occurredAt: nowMs }),
    });
    assert.equal(delWorkRes.status, 200);
    const revokedAfterDelete = await uploadWithToken(mcpTok);
    assert.equal(revokedAfterDelete.status, 401);
    assert.equal((await revokedAfterDelete.json()).error.code, "UPLOAD_TOKEN_REVOKED");

    // 5. Both Clip and shared work context must reject a replayed Account cookie.
    const authHeadersB = { Cookie: `__Host-account_session=${sessionBToken}`, Origin: accountOrigin };
    async function checkSession(headers, status) {
      for (const path of ["/api/v1/clip/session", "/api/v1/account/work-context"]) {
        const res = await fetch(accountOrigin + path, { headers });
        assert.equal(res.status, status, path);
      }
    }
    for (const [id, headers] of [[ACCOUNT_SESSION_ID, authHeadersA], [sessionBId, authHeadersB]]) {
      await checkSession(headers, 200);
      const revoke = await fetch(`${accountOrigin}/api/v1/account/me/sessions/${id}`, {
        method: "DELETE",
        headers,
      });
      assert.equal(revoke.status, 200);
      assert.ok(revoke.headers.getSetCookie().some(cookie =>
        cookie.startsWith("__Host-account_session=;") && cookie.includes("Max-Age=0")
      ));
      const row = await accountDb.prepare("SELECT revoked_at FROM sessions WHERE id = ?").bind(id).first();
      assert.ok(row.revoked_at !== null);
      await checkSession(headers, 401);
    }
    await checkSession(authHeadersA, 401);
  } finally {
    await mf?.dispose();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
