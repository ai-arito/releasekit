import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { chromium } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const artifactsDir = resolve(process.env.CLIP_APP_E2E_OUTPUT || resolve(repo, "test-results/app-e2e"));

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

const CIRCLE_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_2_ID = "33333333-3333-4333-8333-333333333333";
const USER_ID = "44444444-4444-4444-8444-444444444444";
const ACCOUNT_SESSION_ID = "55555555-5555-4555-8555-555555555555";
const SESSION_TOKEN = "e2e-session-token-value-1234567890";
const TOKEN_ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function sha256Base64Url(value) {
  return createHash("sha256").update(value).digest("base64url");
}

function buildFakeAccountWorkerScript(appOrigin) {
  const authData = {
    account: {
      id: USER_ID,
      email: "creator@example.com",
      displayName: "テスト作者",
      avatarUrl: null,
      theme: "dark",
    },
    accountSessionId: ACCOUNT_SESSION_ID,
    services: [
      { id: "account", name: "アカウント", href: "https://account.releasekit.example.com", icon: "account" },
      { id: "clip", name: "クリップ", href: appOrigin, icon: "clip" },
    ],
    circles: [
      {
        id: CIRCLE_ID,
        name: "テストサークル",
        iconUrl: null,
        role: "owner",
        permissions: ["clip.view", "clip.manage"],
        works: [
          { id: PROJECT_ID, name: "森の迷宮 RPG", iconUrl: null },
          { id: PROJECT_2_ID, name: "夜明けのノベル", iconUrl: null },
        ],
      },
    ],
  };

  return `
    import { WorkerEntrypoint } from "cloudflare:workers";
    const AUTH_DATA = ${JSON.stringify(authData)};
    let savedContext = null;
    let contextRevision = 0;

    export class ClipInternalApi extends WorkerEntrypoint {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/authorization") {
          return Response.json({ data: AUTH_DATA });
        }
        if (path === "/work-context/read") {
          return Response.json({ data: { context: savedContext, revision: contextRevision, updatedAt: savedContext ? Date.now() : null } });
        }
        if (path === "/work-context/write") {
          const body = await request.json();
          savedContext = body.context;
          contextRevision += 1;
          return Response.json({ data: { context: savedContext, revision: contextRevision, updatedAt: Date.now() } });
        }
        if (path === "/work-summary") {
          const body = await request.json();
          return Response.json({
            data: {
              works: body.targets.map((t) => ({
                circleId: t.circleId,
                workId: t.workId,
                services: { clip: { status: "not-used" } },
              })),
            },
          });
        }
        if (path === "/theme") {
          const body = await request.json();
          return Response.json({ data: { theme: body.theme } });
        }
        if (path === "/navigation/intent/status") {
          return Response.json({ data: { enabled: false } });
        }
        if (path === "/sessions/revoke") {
          return Response.json({ data: { revoked: true } });
        }
        return Response.json({ error: { code: "NOT_FOUND", message: "not found" } }, { status: 404 });
      }
    }
    export default {
      async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname.startsWith("/__clip-hub/")) {
          const targetPath = url.pathname.slice("/__clip-hub".length) + url.search;
          const headers = new Headers(request.headers);
          headers.delete("host");
          return env.CLIP.fetch(new Request("https://clip.internal" + targetPath, {
            method: request.method,
            headers,
            body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
          }));
        }
        return new Response("fake account worker");
      }
    };
  `;
}

function buildAllowAllLimiterScript() {
  return `
    export default {
      async fetch() { return Response.json({ success: true }); }
    };
  `;
}

async function startStaticServer(rootDir) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const file = resolve(rootDir, "." + decodeURIComponent(url.pathname));
      if (!file.startsWith(rootDir + sep)) {
        res.writeHead(403).end();
        return;
      }
      const body = await readFile(file);
      const ext = file.split(".").pop();
      const mime = ext === "html" ? "text/html; charset=utf-8"
        : ext === "js" ? "application/javascript; charset=utf-8"
        : ext === "ks" ? "text/plain; charset=utf-8"
        : ext === "css" ? "text/css; charset=utf-8"
        : "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

test("Clip v2 full-stack E2E: UI + zero-config plugin download + real engines + MCP tools", { timeout: 300000 }, async (t) => {
  await rm(artifactsDir, { recursive: true, force: true });
  await mkdir(artifactsDir, { recursive: true });
  const recordVideo = process.env.CLIP_E2E_RECORD_VIDEO === "1";

  const migrationsDir = resolve(repo, "database/migrations");
  const migrationFiles = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  const migrationSqls = await Promise.all(migrationFiles.map((f) => readFile(resolve(migrationsDir, f), "utf8")));
  const clipWorkerPath = resolve(repo, "dist/clip_arito/index.js");
  const clientAssetsPath = resolve(repo, "dist/client");

  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1",
    port: 0,
    workers: [
      {
        name: "releasekit-clip",
        modulesRoot: resolve(repo, "dist/clip_arito"),
        modules: collectEsModules(resolve(repo, "dist/clip_arito"), clipWorkerPath),
        compatibilityDate: "2026-08-08",
        compatibilityFlags: ["nodejs_compat"],
        assets: {
          directory: clientAssetsPath,
          binding: "ASSETS",
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: "single-page-application" },
        },
        d1Databases: { DB: "clip-e2e-db" },
        r2Buckets: {
          CLIP_INGEST_RAW: "clip-e2e-ingest-raw",
          CLIP_EVENTS: "clip-e2e-events",
          CLIP_SYMBOLS: "clip-e2e-symbols",
        },
        serviceBindings: {
          ACCOUNT: { name: "fake-account", entrypoint: "ClipInternalApi" },
        },
        ratelimits: {
          SSO_IP_LIMITER: { namespace_id: "1001", simple: { limit: 1000, period: 60 } },
          SSO_TOTAL_LIMITER: { namespace_id: "1002", simple: { limit: 1000, period: 60 } },
          INGEST_IP_LIMITER: { namespace_id: "1003", simple: { limit: 1000, period: 60 } },
          INGEST_CONNECTOR_LIMITER: { namespace_id: "1004", simple: { limit: 1000, period: 60 } },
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
      {
        name: "fake-account",
        modules: true,
        script: buildFakeAccountWorkerScript("https://clip.releasekit.example.com"),
        compatibilityDate: "2026-08-08",
        serviceBindings: {
          CLIP: { name: "releasekit-clip", entrypoint: "AccountHubInternalApi" },
        },
      },
    ],
  }));

  let browser;
  let gameServer;
  try {
    const mfUrl = await mf.ready;
    const appOrigin = `http://localhost:${mfUrl.port}`;

    const db = await mf.getD1Database("DB");
    for (const migrationSql of migrationSqls) {
      const statements = migrationSql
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
    const nowMs = Date.now();
    await db
      .prepare(
        "INSERT INTO sessions (id, token_hash, user_id, account_session_id, created_at, last_seen_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
      )
      .bind(
        "66666666-6666-4666-8666-666666666666",
        sha256Base64Url(SESSION_TOKEN),
        USER_ID,
        ACCOUNT_SESSION_ID,
        nowMs,
        nowMs,
        nowMs + 86_400_000,
      )
      .run();

    const healthRes = await fetch(`${appOrigin}/api/v3/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, "ok");
    assert.equal(healthJson.model, "clip-sentry/3");

    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ...(recordVideo ? { recordVideo: { dir: artifactsDir, size: { width: 1280, height: 800 } } } : {}),
    });

    // Attach __Host-clip_session on same-origin requests via route.fetch (Chromium blocks Cookie override in route.continue for XHR/fetch).
    await context.route(`${appOrigin}/**`, async (route) => {
      const headers = { ...route.request().headers(), cookie: `__Host-clip_session=${SESSION_TOKEN}` };
      const response = await route.fetch({ headers });
      await route.fulfill({ response });
    });

    const page = await context.newPage();

    await t.test("UI: onboarding tour -> project list -> issues empty state -> plugin setup & downloads", async () => {
      await page.goto(`${appOrigin}/app`);
      await page.locator("[data-onboarding-tour='clip']").waitFor({ timeout: 15000 });
      await page.getByRole("button", { name: "次へ" }).click();
      await page.getByRole("button", { name: "次へ" }).click();
      await page.getByRole("button", { name: "はじめる" }).click();
      await page.locator("[data-onboarding-tour='clip']").waitFor({ state: "detached", timeout: 5000 });
      await page.getByRole("heading", { name: "作品を選択" }).waitFor({ timeout: 15000 });
      await page.getByRole("link", { name: "森の迷宮 RPG", exact: true }).click();
      await page.getByRole("heading", { name: "エラー" }).waitFor({ timeout: 15000 });
      await page.getByRole("heading", { name: "まだエラーは届いていません。" }).waitFor({ timeout: 10000 });

      await page.getByRole("link", { name: "AI でワンクリック導入" }).click();
      await page.getByRole("heading", { name: "セットアップ", exact: true }).waitFor({ timeout: 15000 });
      await page.getByRole("heading", { name: "AI に導入をまかせる" }).waitFor({ timeout: 10000 });
      await page.getByText("受付中").first().waitFor({ timeout: 10000 });

      const defaultSetupText = await page.evaluate(() => document.body.innerText);
      assert.equal(defaultSetupText.includes("clip_tok_"), false);
      assert.equal(defaultSetupText.includes("clip_sym_"), false);
      assert.equal(defaultSetupText.includes(CIRCLE_ID), false);
      assert.equal(defaultSetupText.includes(PROJECT_ID), false);
      assert.equal(defaultSetupText.includes("手動セットアップ"), false);
      assert.equal(await page.locator("details.clip-legacy-setup").count(), 0);

      const promptToggle = page.getByRole("button", { name: "送信するプロンプトを確認" });
      assert.equal(await promptToggle.getAttribute("aria-expanded"), "false");
      await promptToggle.click();
      assert.equal(await promptToggle.getAttribute("aria-expanded"), "true");
      await page.locator("#clip-setup-prompt-panel").waitFor({ state: "visible", timeout: 5000 });

      await page.locator("details.clip-dev-disclosure > summary").click();
      const tabConn = page.getByRole("tab", { name: "接続・キー" });
      const tabSymbols = page.getByRole("tab", { name: "シンボル・保護" });
      const tabMcp = page.getByRole("tab", { name: "MCP・テスト" });
      await tabConn.waitFor({ state: "visible", timeout: 5000 });
      assert.equal(await tabConn.getAttribute("aria-selected"), "true");
      await tabSymbols.click();
      assert.equal(await tabSymbols.getAttribute("aria-selected"), "true");
      await tabMcp.click();
      assert.equal(await tabMcp.getAttribute("aria-selected"), "true");
      await page.getByText("利用可能な MCP ツール（24）").waitFor({ state: "visible", timeout: 5000 });
    });

    let downloadedRpgMakerJs = "";
    let embeddedToken = "";
    const gameStageDir = resolve(artifactsDir, "game-stage");
    await t.test("Downloads: zero-config .js, .zip, .tbp contain embedded projectId & ingestToken", async () => {
      const cookieHeader = `__Host-clip_session=${SESSION_TOKEN}`;
      const [rpgRes, zipRes, tbpRes] = await Promise.all([
        fetch(`${appOrigin}/api/v1/projects/${PROJECT_ID}/plugins/rpgmaker?version=2.1.0`, { headers: { Cookie: cookieHeader } }),
        fetch(`${appOrigin}/api/v1/projects/${PROJECT_ID}/plugins/tyrano-zip?version=2.1.0`, { headers: { Cookie: cookieHeader } }),
        fetch(`${appOrigin}/api/v1/projects/${PROJECT_ID}/plugins/tyrano-tbp?version=2.1.0`, { headers: { Cookie: cookieHeader } }),
      ]);
      assert.equal(rpgRes.status, 200);
      assert.equal(zipRes.status, 200);
      assert.equal(tbpRes.status, 200);

      downloadedRpgMakerJs = await rpgRes.text();
      assert.ok(downloadedRpgMakerJs.includes(PROJECT_ID));
      assert.ok(!downloadedRpgMakerJs.includes("__CLIP_PROJECT_ID__"));
      assert.ok(!downloadedRpgMakerJs.includes("__CLIP_INGEST_TOKEN__"));
      assert.ok(downloadedRpgMakerJs.includes("2.1.0"));
      const tokenMatch = /"clip_tok_[A-Za-z0-9_-]+"/.exec(downloadedRpgMakerJs);
      assert.ok(tokenMatch, "Embedded clip_tok_ must exist in downloaded RPG Maker JS");
      embeddedToken = tokenMatch[0].slice(1, -1);

      const zipBuf = Buffer.from(await zipRes.arrayBuffer());
      const tbpBuf = Buffer.from(await tbpRes.arrayBuffer());
      assert.equal(zipBuf.subarray(0, 4).toString("hex"), "504b0304");
      assert.equal(tbpBuf.subarray(0, 4).toString("hex"), "504b0304");
      const zipFile = resolve(artifactsDir, "clip_error.zip");
      const tbpFile = resolve(artifactsDir, "clip_error.tbp");
      await writeFile(zipFile, zipBuf);
      await writeFile(tbpFile, tbpBuf);

      const pluginProjectsDir = resolve(repo, "test-results/error-plugins/projects");
      await cp(pluginProjectsDir, gameStageDir, { recursive: true });

      await writeFile(
        resolve(gameStageDir, "rpgmaker-real/js/plugins/ClipErrorCollector.js"),
        downloadedRpgMakerJs,
      );

      const tyranoPluginParent = resolve(gameStageDir, "tyrano/data/others/plugin");
      await rm(resolve(tyranoPluginParent, "clip_error"), { recursive: true, force: true });
      execFileSync(process.platform === "win32" ? "python" : "python3", [
        "-c",
        `import zipfile, sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])`,
        tbpFile,
        tyranoPluginParent,
      ]);
      const extractedConfig = await readFile(resolve(tyranoPluginParent, "clip_error/config.js"), "utf8");
      assert.ok(extractedConfig.includes(PROJECT_ID));
      assert.ok(extractedConfig.includes(embeddedToken));
      assert.ok(extractedConfig.includes("2.1.0"));
    });

    gameServer = await startStaticServer(gameStageDir);
    await t.test("Real engines send errors directly to real Clip Worker + D1", async () => {
      const gameContext = await browser.newContext({ viewport: { width: 1000, height: 700 } });
      await gameContext.route("https://clip.releasekit.example.com/**", async (route) => {
        const reqUrl = new URL(route.request().url());
        const response = await route.fetch({ url: `${appOrigin}${reqUrl.pathname}${reqUrl.search}` });
        await route.fulfill({ response });
      });

      const mzPage = await gameContext.newPage();
      await mzPage.goto(`${gameServer.base}/rpgmaker-real/index.html`);
      await mzPage.waitForFunction(() => window.ready === true, undefined, { timeout: 15000 });
      const mzIngestPromise = mzPage.waitForResponse((res) => res.url().includes(`/api/${PROJECT_ID}/envelope`) && res.status() === 200);
      await mzPage.evaluate(() => {
        window.firePrintError(
          "Cannot read properties of undefined (reading 'hp')",
          "TypeError: Cannot read properties of undefined (reading 'hp')\n    at Game_Interpreter.command355 (js/plugins/BossBattle.js:128:15)\n    at Game_Interpreter.executeCommand (js/rmmz_objects.js:9124:22)",
        );
      });
      const mzRes = await mzIngestPromise;
      const mzBody = await mzRes.json();
      assert.ok(typeof mzBody.id === "string" && mzBody.id.length > 0);
      await mzPage.close();

      const tyranoPage = await gameContext.newPage();
      await tyranoPage.goto(`${gameServer.base}/tyrano/index.html`);
      await tyranoPage.waitForFunction(() => window.ready === true, undefined, { timeout: 15000 });
      const tyranoIngestPromise = tyranoPage.waitForResponse((res) => res.url().includes(`/api/${PROJECT_ID}/envelope`) && res.status() === 200);
      await tyranoPage.evaluate(() => {
        TYRANO.kag.error("シナリオ変数 f.hero_hp が未定義です");
      });
      const tyranoRes = await tyranoIngestPromise;
      const tyranoBody = await tyranoRes.json();
      assert.ok(typeof tyranoBody.id === "string" && tyranoBody.id.length > 0);
      await tyranoPage.close();

      await gameContext.unrouteAll({ behavior: "ignoreErrors" });
      await gameContext.close();
    });

    await t.test("UI displays both real-engine errors with plain-Japanese titles, context, breadcrumbs, and supports resolve/note", async () => {
      await page.getByRole("link", { name: "エラー", exact: true }).click();
      await page.getByRole("link", { name: /スクリプト実行でデータが取得できず進行できない/ }).waitFor({ timeout: 15000 });
      await page.getByRole("link", { name: /シナリオ変数 f\.hero_hp が未定義です/ }).waitFor({ timeout: 15000 });
      await page.waitForTimeout(500);

      await page.getByRole("link", { name: /シナリオ変数 f\.hero_hp が未定義です/ }).click();
      await page.getByRole("heading", { name: /シナリオ変数 f\.hero_hp が未定義です/ }).waitFor({ timeout: 15000 });
      await page.getByRole("heading", { name: "プレイヤーへの影響と確認ポイント" }).waitFor({ timeout: 10000 });
      await page.getByText("chapter01.ks").first().waitFor({ timeout: 10000 });
      await page.getByText("arrival").first().waitFor({ timeout: 10000 });
      await page.getByText("[jump] chapter01.ks *arrival").waitFor({ timeout: 10000 });
      await page.waitForTimeout(500);

      await page.getByLabel("調査メモ").fill("chapter01.ks *arrival の直前で f.hero_hp を初期化する");
      await page.getByRole("button", { name: "メモを保存" }).click();
      await page.getByText("メモを保存しました").waitFor({ timeout: 10000 });
      await page.waitForTimeout(300);

      await page.getByRole("button", { name: "解決済みにする" }).click();
      await page.getByRole("button", { name: "未解決に戻す" }).waitFor({ timeout: 10000 });
      await page.waitForTimeout(400);

      await page.getByRole("link", { name: "エラー一覧" }).click();
      await page.getByRole("link", { name: /スクリプト実行でデータが取得できず進行できない/ }).click();
      await page.getByRole("heading", { name: "プレイヤーへの影響と確認ポイント" }).waitFor({ timeout: 10000 });
      await page.getByText("js/plugins/BossBattle.js").first().waitFor({ timeout: 15000 });
      await page.getByText("技術詳細（スタックトレース・エラーコード）").click();
      await page.getByText("Cannot read properties of undefined (reading 'hp')").first().waitFor({ timeout: 10000 });
      await page.waitForTimeout(600);
    });

    await t.test("MCP AccountHubInternalApi: all 13 tools + unified summary/search work end-to-end", async () => {
      const accountWorker = await mf.getWorker("fake-account");
      const hubFetch = (path, init) => accountWorker.fetch(`https://account.internal/__clip-hub${path}`, init);
      const hubAuth = {
        account: {
          id: USER_ID,
          email: "creator@example.com",
          displayName: "テスト作者",
          avatarUrl: null,
          theme: "dark",
        },
        circles: [
          {
            id: CIRCLE_ID,
            name: "テストサークル",
            role: "owner",
            permissions: ["clip.view", "clip.manage"],
            works: [
              { id: PROJECT_ID, name: "森の迷宮 RPG" },
              { id: PROJECT_2_ID, name: "夜明けのノベル" },
            ],
          },
        ],
      };

      async function callTool(name, input) {
        const res = await hubFetch("/tools/call", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ authorization: hubAuth, name, input }),
        });
        const json = await res.json();
        assert.equal(res.status, 200, `MCP tool ${name} failed: ${JSON.stringify(json)}`);
        return json.data;
      }

      const listRes = await hubFetch("/tools/list");
      assert.equal(listRes.status, 200);
      const catalog = await listRes.json();
      assert.equal(catalog.tools.length, 24);

      const projectsData = await callTool("list_projects", { circleId: CIRCLE_ID });
      assert.equal(projectsData.projects.length, 2);
      assert.equal(projectsData.projects[0].openIssues, 1);

      const setupData = await callTool("get_project_setup", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
      assert.equal(setupData.enabled, true);
      assert.equal(setupData.tokenHint, embeddedToken.slice(-4));
      assert.ok(setupData.dsnHint.includes("****"));
      assert.ok(setupData.envelopeEndpoint.includes(`/api/${PROJECT_ID}/envelope/`));

      const dsnData = await callTool("get_dsn_setup", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
      assert.match(dsnData.dsn, /^https:\/\/[a-f0-9]{32}@clip\.releasekit\.example\.com\//);

      const releaseHealth = await callTool("get_release_health", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
      assert.ok(Array.isArray(releaseHealth.releases) && releaseHealth.releases.length >= 1);
      assert.equal(releaseHealth.releases[0].version, "2.1.0");
      assert.ok(releaseHealth.releases[0].sessionsTotal >= 1);

      const debugFilesData = await callTool("list_debug_files", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
      assert.ok(Array.isArray(debugFilesData.files));
      const missingSymData = await callTool("check_missing_symbols", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
      assert.ok(Array.isArray(missingSymData.missing));
      assert.equal(typeof missingSymData.uploadCommandExample, "string");

      const bundle = await callTool("get_plugin_bundle", { circleId: CIRCLE_ID, projectId: PROJECT_ID, engine: "tyrano" });
      assert.equal(bundle.files.length, 4);
      assert.ok(bundle.files.find((f) => f.path.endsWith("config.js")).content.includes(embeddedToken));

      const listed = await callTool("list_issues", { circleId: CIRCLE_ID, projectId: PROJECT_ID, status: "all" });
      assert.equal(listed.items.length, 2);
      const openIssue = listed.items.find((i) => i.status === "open");
      assert.ok(openIssue);

      const detail = await callTool("get_issue", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: openIssue.id });
      assert.ok(detail.aiContext.markdown.includes("BossBattle.js"));
      assert.equal(detail.events.length, 1);

      const evList = await callTool("list_issue_events", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: openIssue.id });
      assert.equal(evList.items.length, 1);

      const evDetail = await callTool("get_event", { circleId: CIRCLE_ID, projectId: PROJECT_ID, eventId: evList.items[0].id });
      assert.equal(evDetail.engine, "rpgmaker");

      const aiExport = await callTool("export_issues_for_ai", { circleId: CIRCLE_ID, projectId: PROJECT_ID, status: "all", format: "markdown" });
      assert.equal(aiExport.count, 2);
      assert.ok(aiExport.markdown.includes("Clip Error Report: 森の迷宮 RPG"));

      const updated = await callTool("update_issue", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: openIssue.id, note: "MCP から追記" });
      assert.equal(updated.note, "MCP から追記");

      const testSend = await callTool("send_test_error", { circleId: CIRCLE_ID, projectId: PROJECT_ID, engine: "tyrano" });
      assert.equal(testSend.acceptance, "stored");

      const disabled = await callTool("update_project_settings", { circleId: CIRCLE_ID, projectId: PROJECT_ID, enabled: false });
      assert.equal(disabled.enabled, false);
      const rejectedRes = await fetch(`${appOrigin}/ingest/v1/${PROJECT_ID}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${embeddedToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ engine: "rpgmaker", error: { message: "while disabled" } }),
      });
      assert.equal(rejectedRes.status, 409);
      await callTool("update_project_settings", { circleId: CIRCLE_ID, projectId: PROJECT_ID, enabled: true });

      const rotated = await callTool("rotate_ingest_token", { circleId: CIRCLE_ID, projectId: PROJECT_ID });
      assert.notEqual(rotated.tokenHint, embeddedToken.slice(-4));
      const oldTokenRes = await fetch(`${appOrigin}/ingest/v1/${PROJECT_ID}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${embeddedToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ engine: "rpgmaker", error: { message: "old token" } }),
      });
      assert.equal(oldTokenRes.status, 401);

      const deleted = await callTool("delete_issue", { circleId: CIRCLE_ID, projectId: PROJECT_ID, issueId: testSend.issueId });
      assert.equal(deleted.deleted, true);

      const readAuth = {
        account: { id: USER_ID },
        circles: [{ id: CIRCLE_ID, permissions: ["clip.view"], works: [{ id: PROJECT_ID }, { id: PROJECT_2_ID }] }],
      };
      const summaryRes = await hubFetch("/work-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authorization: readAuth,
          targets: [{ circleId: CIRCLE_ID, workId: PROJECT_ID }],
          asOf: Date.now(),
        }),
      });
      assert.equal(summaryRes.status, 200);
      const summaryJson = await summaryRes.json();
      assert.equal(summaryJson.data.works[0].summary.status, "ready");
      assert.equal(summaryJson.data.works[0].summary.value.unresolved.value, 1);

      const searchRes = await hubFetch("/navigation/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authorization: readAuth,
          context: { circleId: CIRCLE_ID, workId: PROJECT_ID },
          query: "BossBattle",
          limit: 10,
        }),
      });
      assert.equal(searchRes.status, 200);
      const searchJson = await searchRes.json();
      assert.equal(searchJson.data.results.length, 1);
      assert.ok(searchJson.data.results[0].href.includes(`/app/projects/${PROJECT_ID}/issues/`));
    });

    const video = page.video();
    await context.close();
    if (video) {
      const videoPath = await video.path();
      await writeFile(resolve(artifactsDir, "video-path.txt"), videoPath);
    }
  } finally {
    if (browser) await browser.close();
    if (gameServer) await gameServer.close();
    await mf.dispose();
  }
});
