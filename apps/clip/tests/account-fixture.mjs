import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

export const CIRCLE_ID = "11111111-1111-4111-8111-111111111111";
export const USER_ID = "44444444-4444-4444-8444-444444444444";
export const ACCOUNT_SESSION_ID = "55555555-5555-4555-8555-555555555555";

// Build both workspaces with npm run build:account and npm run build:clip before running the v3 suites.
const account = resolve(import.meta.dirname, "../../account");

export function clipRuntime(options) {
  const clip = options.workers[0];
  const root = resolve(account, "dist/releasekit_account");
  const accountWorker = {
    name: "releasekit-account",
    modulesRoot: root,
    modules: ["index.js", ...readdirSync(root, { recursive: true })
      .filter(file => file !== "index.js" && file.endsWith(".js"))]
      .map(file => ({ type: "ESModule", path: resolve(root, file) })),
    compatibilityDate: clip.compatibilityDate,
    compatibilityFlags: ["nodejs_compat"],
    unsafeDirectSockets: [{ host: "127.0.0.1", port: 0 }],
    assets: {
      directory: resolve(account, "dist/client"),
      binding: "ASSETS",
      routerConfig: { has_user_worker: true },
      assetConfig: { not_found_handling: "single-page-application" },
    },
    d1Databases: { DB: "account-db", CLIP_DB: clip.d1Databases.DB },
    r2Buckets: { CLIP_EVENTS: clip.r2Buckets.CLIP_EVENTS, CLIP_SYMBOLS: clip.r2Buckets.CLIP_SYMBOLS },
    serviceBindings: {
      CLIP_INGEST: { name: clip.name, entrypoint: "ClipIngestInternalApi" },
      CLIP_HUB: { name: clip.name, entrypoint: "AccountHubInternalApi" },
    },
    bindings: {
      APP_ORIGIN: clip.bindings.ACCOUNT_ORIGIN,
      CLIP_PUBLIC_ORIGIN: clip.bindings.APP_ORIGIN,
      SESSION_TTL_DAYS: clip.bindings.SESSION_TTL_DAYS,
      ...Object.fromEntries(Object.entries(clip.bindings).filter(([key]) =>
        key === "LOGSET_PUBLIC_ORIGIN" || key === "CLIP_MAX_SYMBOLS_BYTES" || key === "CLIP_PROJECT_SYMBOLS_MAX_BYTES"
      )),
    },
    ratelimits: { CLIP_SYMBOL_UPLOAD_LIMITER: { namespace_id: "5101", simple: { limit: 1000, period: 60 } } },
  };
  return new Miniflare(convertV4MiniflareOptions({ ...options, workers: [...options.workers, accountWorker] }));
}

export async function seedAccount(mf, token, projects) {
  const db = await mf.getD1Database("DB", "releasekit-account");
  const dir = resolve(account, "migrations");
  for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
    const statements = unstable_splitSqlQuery(readFileSync(resolve(dir, file), "utf8"));
    await db.batch(statements.map(sql => db.prepare(sql)));
  }
  const now = Date.now();
  const expires = now + 86_400_000;
  const hash = createHash("sha256").update(token).digest("base64url");
  await db.batch([
    db.prepare("INSERT INTO users(id,email,email_verified_at,display_name,theme,status,webauthn_user_id,created_at,updated_at) VALUES(?,'creator@example.com',?,'テスト作者','dark','active',?,?,?)").bind(USER_ID, now, USER_ID, now, now),
    db.prepare("INSERT INTO circles(id,name,status,created_at,updated_at) VALUES(?,'テストサークル','active',?,?)").bind(CIRCLE_ID, now, now),
    db.prepare("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'owner',?)").bind(CIRCLE_ID, USER_ID, now),
    ...projects.map(id => db.prepare("INSERT INTO works(id,circle_id,name,status,created_at,updated_at) VALUES(?,?,?,'active',?,?)").bind(id, CIRCLE_ID, id, now, now)),
    db.prepare("INSERT INTO sessions(id,user_id,token_hash,device_name,user_agent,created_at,last_used_at,expires_at,absolute_expires_at) VALUES(?,?,?,'test','test',?,?,?,?)").bind(ACCOUNT_SESSION_ID, USER_ID, hash, now, now, expires, expires),
  ]);
  const url = await mf.unsafeGetDirectURL("releasekit-account");
  return `http://localhost:${url.port}`;
}
