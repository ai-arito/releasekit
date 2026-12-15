import { createServer } from "node:http";
import { cp, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { transform } from "esbuild";
import { z } from "zod";

const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, "../../..");
export const defaultOutput = resolve(repo, "test-results/error-plugins");
export const E2E_PROJECT_ID = "00000000-0000-4000-8000-000000000001";
export const E2E_INGEST_TOKEN = "clip_tok_e2e_only_token_value";
export const E2E_PUBLIC_KEY = "0123456789abcdef0123456789abcdef";
export const E2E_GAME_VERSION = "1.2.0";

async function prepareEngineAssets(project) {
  const assets = JSON.parse(
    await readFile(resolve(here, "fixtures/engine-assets.json"), "utf8"),
  );
  const vendor = resolve(project, "vendor");
  await mkdir(vendor, { recursive: true });
  await Promise.all(
    assets.map(async (asset) => {
      const target = resolve(vendor, asset.file);
      let body;
      try {
        body = await readFile(target);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        const response = await fetch(asset.url, {
          signal: AbortSignal.timeout(30000),
        });
        assert.equal(response.status, 200, asset.url);
        body = Buffer.from(await response.arrayBuffer());
        if (asset.format === "jsdoc-source") {
          const code =
            /<pre[^>]*id="source-code"[^>]*><code>([\s\S]*?)<\/code><\/pre>/.exec(
              body.toString(),
            );
          assert.ok(code, "Expected public MZ JSDoc source: " + asset.url);
          const entities = {
            "&amp;": "&",
            "&lt;": "<",
            "&gt;": ">",
            "&quot;": '"',
            "&#39;": "'",
          };
          body = Buffer.from(
            code[1].replace(
              /&amp;|&lt;|&gt;|&quot;|&#39;/g,
              (value) => entities[value],
            ),
          );
        }
        await writeFile(target, body);
      }
      assert.equal(
        createHash("sha256").update(body).digest("hex"),
        asset.sha256,
        "Engine asset changed; review its source before updating the manifest: " +
          asset.file,
      );
    }),
  );
  const core = await readFile(resolve(vendor, "rmmz_core.js"));
  for (const file of ["utils.js", "graphics.js"]) {
    const official = await readFile(resolve(vendor, file));
    assert.ok(
      core.includes(official),
      "MZ core must contain the exact official JSDoc source bytes: " + file,
    );
  }
}

function renderRpgMakerForFixture(template, config) {
  return template
    .replaceAll("* @default __CLIP_GAME_VERSION__", `* @default ${config.gameVersion}`)
    .replaceAll("* @default __CLIP_PROJECT_ID__", `* @default ${config.projectId}`)
    .replaceAll("* @default __CLIP_INGEST_TOKEN__", `* @default ${config.ingestToken}`)
    .replaceAll('"__CLIP_PROJECT_ID__"', JSON.stringify(config.projectId))
    .replaceAll('"__CLIP_INGEST_TOKEN__"', JSON.stringify(config.ingestToken))
    .replaceAll('"__CLIP_PUBLIC_KEY__"', JSON.stringify(config.publicKey))
    .replaceAll('"__CLIP_DSN__"', JSON.stringify(config.dsn))
    .replaceAll('"__CLIP_ENDPOINT__"', JSON.stringify(config.endpoint))
    .replaceAll('"__CLIP_ENVELOPE_ENDPOINT__"', JSON.stringify(config.envelopeEndpoint))
    .replaceAll('"__CLIP_GAME_VERSION__"', JSON.stringify(config.gameVersion));
}

function renderTyranoConfigForFixture(template, config) {
  return template
    .replaceAll("__CLIP_PROJECT_ID__", config.projectId)
    .replaceAll("__CLIP_INGEST_TOKEN__", config.ingestToken)
    .replaceAll("__CLIP_PUBLIC_KEY__", config.publicKey)
    .replaceAll("__CLIP_DSN__", config.dsn)
    .replaceAll("__CLIP_ENDPOINT__", config.endpoint)
    .replaceAll("__CLIP_ENVELOPE_ENDPOINT__", config.envelopeEndpoint)
    .replaceAll("__CLIP_GAME_VERSION__", config.gameVersion);
}

function parseEnvelopeText(text) {
  const lines = text.split("\n").filter((l) => l.length > 0);
  const header = JSON.parse(lines[0]);
  const items = [];
  for (let i = 1; i + 1 < lines.length; i += 2) {
    const itemHeader = JSON.parse(lines[i]);
    const payload = JSON.parse(lines[i + 1]);
    items.push({ header: itemHeader, payload });
  }
  return { header, items };
}

function mapSentryEventToReportView(ev) {
  const engine = ev.tags?.engine || (ev.contexts?.rpgmaker ? "rpgmaker" : ev.contexts?.tyrano ? "tyrano" : "custom");
  const exc = ev.exception?.values?.[0] || {};
  return {
    engine,
    engineVersion: ev.tags?.engineVersion || "",
    gameVersion: ev.release || "",
    error: {
      name: exc.type || "Error",
      message: exc.value || "",
      stack: ev.extra?._clipRawStack || "",
    },
    context: ev.contexts?.[engine] || {},
    breadcrumbs: (ev.breadcrumbs?.values || []).map((b) => ({
      t: Math.round((b.timestamp || 0) * 1000),
      category: b.category,
      message: b.message,
      ...(b.data ? { data: b.data } : {}),
    })),
    environment: {
      platform: ev.contexts?.os?.name || "",
      userAgent: ev.request?.headers?.["User-Agent"] || "",
    },
    externalId: ev.event_id,
    externalRevision: ev.extra?._clipExternalRevision ?? 1,
    occurrences: ev.extra?._clipOccurrences ?? 1,
    reporterId: ev.user?.id || "",
    occurredAt: Math.round((ev.timestamp || 0) * 1000),
  };
}

export async function createFixtureMock(output = defaultOutput, port = 0) {
  await mkdir(output, { recursive: true });
  const source = await readFile(resolve(repo, "../../packages/clip-core/src/clip-sentry.ts"), "utf8");
  const compiled = await transform(source, { loader: "ts", format: "cjs" });
  const moduleObj = { exports: {} };
  new Function("require", "exports", "module", compiled.code)(
    (id) => {
      if (id === "zod") return { z };
      throw new Error("Unexpected require: " + id);
    },
    moduleObj.exports,
    moduleObj,
  );
  const ingestEventSchema = moduleObj.exports.ingestEventSchema;
  assert.ok(ingestEventSchema, "ingestEventSchema must be exported from shared/clip-sentry.ts");

  const project = resolve(output, "projects");
  await cp(resolve(here, "fixtures"), project, { recursive: true });
  await prepareEngineAssets(project);

  const embedConfig = {
    projectId: E2E_PROJECT_ID,
    ingestToken: E2E_INGEST_TOKEN,
    publicKey: E2E_PUBLIC_KEY,
    dsn: `https://${E2E_PUBLIC_KEY}@clip.releasekit.example.com/${E2E_PROJECT_ID}`,
    endpoint: `https://clip.releasekit.example.com/ingest/v1/${E2E_PROJECT_ID}`,
    envelopeEndpoint: `https://clip.releasekit.example.com/api/${E2E_PROJECT_ID}/envelope/`,
    gameVersion: E2E_GAME_VERSION,
  };

  const tyrano = resolve(project, "tyrano/data/others/plugin/clip_error");
  for (const file of ["init.ks", "clip-error.js", "clip_error.builder.js"]) {
    await copyFile(resolve(repo, "plugins/tyrano/clip_error", file), resolve(tyrano, file));
  }
  const tyranoConfigTemplate = await readFile(
    resolve(repo, "plugins/tyrano/clip_error/config.js"),
    "utf8",
  );
  await writeFile(resolve(tyrano, "config.js"), renderTyranoConfigForFixture(tyranoConfigTemplate, embedConfig));

  const rpgmakerTemplate = await readFile(resolve(repo, "plugins/rpgmaker/ClipErrorCollector.js"), "utf8");
  const renderedRpgMaker = renderRpgMakerForFixture(rpgmakerTemplate, embedConfig);
  for (const engine of ["rpgmaker", "rpgmaker-real"]) {
    const rpgmaker = resolve(project, engine, "js/plugins");
    await mkdir(rpgmaker, { recursive: true });
    await writeFile(resolve(rpgmaker, "ClipErrorCollector.js"), renderedRpgMaker);
  }

  const mock = {
    attempts: [],
    sessions: [],
    resources: [],
    received: new Map(),
    mode: { status: 200 },
    schemaSha256: createHash("sha256").update(source).digest("hex"),
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Content-Encoding, X-Sentry-Auth");
      res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      if (req.method === "OPTIONS") {
        res.writeHead(204).end();
        return;
      }

      if (req.method === "POST" && /^\/api\/[^/]+\/envelope\/?$/u.test(url.pathname)) {
        const buffers = [];
        for await (const chunk of req) buffers.push(chunk);
        const body = Buffer.concat(buffers);
        const auth = req.headers["x-sentry-auth"] || "";
        const validAuth = auth.includes(`sentry_key=${E2E_PUBLIC_KEY}`) || auth.includes(`sentry_key=${E2E_INGEST_TOKEN}`);
        if (!validAuth) {
          res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { code: "UNAUTHORIZED" } }));
          return;
        }
        let parsed;
        try {
          parsed = parseEnvelopeText(body.toString("utf8"));
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { code: "INVALID_ENVELOPE" } }));
          return;
        }

        const eventItem = parsed.items.find((it) => it.header.type === "event");
        const sessionItems = parsed.items.filter((it) => it.header.type === "session");
        for (const s of sessionItems) {
          mock.sessions.push({
            path: url.pathname,
            header: parsed.header,
            session: s.payload,
            serverTime: Date.now(),
          });
        }

        if (!eventItem) {
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ id: parsed.header.event_id || "session-ok" }));
          return;
        }

        const report = mapSentryEventToReportView(eventItem.payload);
        const status = body.length > 65536 ? 413 : mock.mode.status;
        let duplicate = false;
        let acceptance;
        const code = status === 429 ? "RATE_LIMITED" : "REJECTED";
        if (status === 200) {
          const identity = `${url.pathname}/${report.externalId}`;
          let receipt = mock.received.get(identity);
          if (!receipt) {
            receipt = { maxRevision: report.externalRevision, revisions: new Set([report.externalRevision]), current: report };
            mock.received.set(identity, receipt);
            acceptance = "stored";
          } else if (report.externalRevision <= receipt.maxRevision) {
            duplicate = true;
            acceptance = "duplicate";
          } else {
            receipt.maxRevision = report.externalRevision;
            receipt.revisions.add(report.externalRevision);
            receipt.current = report;
            acceptance = "updated";
          }
        }
        mock.attempts.push({
          sequence: mock.attempts.length + 1,
          path: url.pathname,
          method: req.method,
          bytes: body.length,
          status,
          schemaValid: true,
          envelopeHeader: parsed.header,
          sentryEvent: eventItem.payload,
          envelopeSessions: sessionItems.map((s) => s.payload),
          report,
          duplicate,
          acceptance,
          code: status === 200 ? undefined : code,
          serverTime: Date.now(),
          mode: { ...mock.mode },
        });
        if (mock.mode.expose) res.setHeader("Access-Control-Expose-Headers", "Retry-After");
        if (mock.mode.retryAfter) res.setHeader("Retry-After", mock.mode.retryAfter);
        res.writeHead(status, { "Content-Type": "application/json" }).end(
          JSON.stringify(status === 200 ? { id: report.externalId } : { error: { code } }),
        );
        return;
      }

      if (req.method === "POST" && url.pathname.startsWith("/ingest/v1/")) {
        const buffers = [];
        for await (const chunk of req) buffers.push(chunk);
        const body = Buffer.concat(buffers);
        let report;
        let validation;
        try {
          report = JSON.parse(body.toString());
          validation = ingestEventSchema.safeParse(report);
        } catch {
          validation = { success: false };
        }
        let status = body.length > 65536 ? 413 : validation.success ? mock.mode.status : 422;
        if (
          req.headers.authorization !== `Bearer ${E2E_INGEST_TOKEN}` ||
          req.headers["content-type"] !== "application/json"
        ) {
          status = 401;
        }
        res.writeHead(status, { "Content-Type": "application/json" }).end(
          JSON.stringify(
            status === 200
              ? { data: { issueId: report.externalId || "legacy", eventId: report.externalId || "legacy", acceptance: "stored" } }
              : { error: { code: "REJECTED" } },
          ),
        );
        return;
      }

      mock.resources.push(url.pathname);
      const file = resolve(project, "." + url.pathname);
      if (!file.startsWith(project + sep)) {
        res.writeHead(403).end();
        return;
      }
      let body;
      try {
        body = await readFile(file);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        res.writeHead(404).end();
        return;
      }
      const type = file.endsWith(".html")
        ? "text/html"
        : file.endsWith(".ks")
          ? "text/plain"
          : file.endsWith(".js")
            ? "application/javascript"
            : "application/octet-stream";
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" }).end(body);
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain" }).end(String(error));
    }
  });
  await new Promise((resolveListen) => server.listen(port, "127.0.0.1", resolveListen));
  mock.base = "http://127.0.0.1:" + server.address().port;
  mock.projectDir = project;
  mock.close = () => new Promise((resolveClose) => server.close(resolveClose));
  return mock;
}
