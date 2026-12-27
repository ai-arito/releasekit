import { readdirSync } from "node:fs";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { clipRuntime, seedAccount } from "./account-fixture.mjs";

export const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
export const PROJECT_B_ID = "33333333-3333-4333-8333-333333333333";

export async function seedProjects(mf, token) {
  const accountOrigin = await seedAccount(mf, token, [PROJECT_ID, PROJECT_B_ID]);
  const authHeaders = { Cookie: "__Host-account_session=" + token, Origin: accountOrigin };
  return { accountOrigin, authHeaders };
}

export function postEnvelope(url, body) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body,
  });
}

export const repo = resolve(import.meta.dirname, "..");
export const clipWorker = fileURLToPath(import.meta.resolve("@service-arito/clip-core/worker"));

function stub(name, filter, contents) {
  return {
    name,
    setup(plugin) {
      plugin.onResolve({ filter }, ({ path }) => ({ path, namespace: name }));
      plugin.onLoad({ filter: /.*/, namespace: name }, () => ({ contents }));
    },
  };
}

const sentry = stub("sentry", /^@sentry\/cloudflare$/, "export function captureException() {}");
const workers = stub("workers", /^cloudflare:workers$/, "export class WorkerEntrypoint {}");
const raw = {
  name: "raw-text",
  setup(plugin) {
    plugin.onResolve({ filter: /\?raw$/ }, ({ resolveDir, path }) => ({
      path: resolve(resolveDir, path.slice(0, -4)),
      namespace: "raw-text",
    }));
    plugin.onLoad({ filter: /.*/, namespace: "raw-text" }, async ({ path }) => ({
      contents: await readFile(path, "utf8"),
      loader: "text",
    }));
  },
};

export const rawPlugins = [raw, sentry];
export const workerPlugins = [workers, sentry];

export function createImporter(tmpDir, plugins = []) {
  return async (relPath) => {
    const options = { entryPoints: [resolve(repo, relPath)], bundle: true, format: "esm", platform: "node", plugins };
    if (!tmpDir) {
      const result = await build({ ...options, write: false, target: "es2022" });
      return import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));
    }
    await mkdir(tmpDir, { recursive: true });
    const outfile = resolve(tmpDir, relPath.replace(/[^a-zA-Z0-9]/g, "_") + ".mjs");
    await build({ ...options, target: "node20", outfile });
    return import(pathToFileURL(outfile).href + "?t=" + Date.now());
  };
}

export const standardLimits = {
  SSO_IP_LIMITER: 1000,
  SSO_TOTAL_LIMITER: 1000,
  INGEST_IP_LIMITER: 1000,
  INGEST_CONNECTOR_LIMITER: 1000,
};

export function startClip({ name, namespace, limits, token, bindings, assets = true }) {
  const modulesRoot = resolve(repo, "dist/releasekit_clip");
  const ratelimits = Object.entries(limits).map(([key, limit], index) => [
    key, { namespace_id: String(namespace + index), simple: { limit, period: 60 } },
  ]);
  return clipRuntime({
    host: "127.0.0.1",
    port: 0,
    workers: [{
      name: "releasekit-clip",
      modulesRoot,
      modules: collectEsModules(modulesRoot, resolve(modulesRoot, "index.js")),
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      ...(assets && {
        assets: {
          directory: resolve(repo, "dist/client"),
          binding: "ASSETS",
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: "single-page-application" },
        },
      }),
      d1Databases: { DB: name + "-db" },
      r2Buckets: {
        CLIP_INGEST_RAW: name + "-raw",
        CLIP_EVENTS: name + "-events",
        CLIP_SYMBOLS: name + "-symbols",
      },
      ratelimits: Object.fromEntries(ratelimits),
      bindings: {
        APP_ORIGIN: "https://clip.releasekit.example.com",
        ACCOUNT_ORIGIN: "https://releasekit.app",
        SSO_CLIENT_ID: "clip",
        SESSION_TTL_DAYS: "30",
        TOKEN_ENCRYPTION_KEY: token,
        SERVICE_EMERGENCY_STOP: "false",
        ...bindings,
      },
    }],
  });
}

export async function loadMigrations() {
  const dir = resolve(repo, "database/migrations");
  const files = (await readdir(dir)).filter((file) => file.endsWith(".sql")).sort();
  const entries = await Promise.all(files.map(async (file) => [file, await readFile(resolve(dir, file), "utf8")]));
  return async (db, include = () => true) => {
    if (typeof include === "string") {
      const migration = entries.find(([file]) => file === include);
      if (!migration) throw new Error("Missing migration " + include);
      return runMigrationSql(db, migration[1]);
    }
    for (const [file, sql] of entries) {
      if (include(file)) await runMigrationSql(db, sql);
    }
  };
}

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

export function buildBinaryEnvelope(headerObj, items) {
  const parts = [Buffer.from(JSON.stringify(headerObj) + "\n", "utf8")];
  for (const item of items) {
    const payloadBuf = Buffer.isBuffer(item.payload)
      ? item.payload
      : Buffer.from(typeof item.payload === "string" ? item.payload : JSON.stringify(item.payload), "utf8");
    const hdr = { ...item.header, ...(item.omitLength ? {} : { length: payloadBuf.byteLength }) };
    parts.push(Buffer.from(JSON.stringify(hdr) + "\n", "utf8"));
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
