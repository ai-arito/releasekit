import { test } from "node:test";
import { writeFile, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import {
  createFixtureMock,
  defaultOutput,
  E2E_GAME_VERSION,
  E2E_PROJECT_ID,
} from "./mock.mjs";

test("Clip v2 error plugins E2E (TyranoScript + RPG Maker MZ real core)", { timeout: 600000 }, async (t) => {
  const artifacts = resolve(process.env.CLIP_PLUGIN_E2E_OUTPUT || defaultOutput);
  await mkdir(artifacts, { recursive: true });
  await rm(resolve(artifacts, "failure.txt"), { force: true });
  const mock = await createFixtureMock(artifacts);
  const attempts = mock.attempts;
  const base = mock.base;
  let loseResponse = false;
  let offline = false;
  let held = null;
  const checks = [];
  let status = "failed";
  let failure;
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  async function until(check, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("Timeout: " + label);
      await delay(20);
    }
  }

  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });

    for (const engine of ["tyrano", "rpgmaker"]) {
      const context = await browser.newContext({
        viewport: { width: 1000, height: 700 },
        serviceWorkers: "block",
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) Browser/E2E /home/ua-user/game 10.1.2.3 [2001:db8::8]",
      });
      const page = await context.newPage();
      await context.route("https://clip.releasekit.example.com/**", async (route) => {
        if (offline) {
          await route.abort("internetdisconnected");
          return;
        }
        if (held) await held.promise;
        const response = await route.fetch({
          url: base + new URL(route.request().url()).pathname,
          maxRedirects: 0,
          maxRetries: 0,
        });
        if (loseResponse) {
          loseResponse = false;
          await route.abort("connectionreset");
          return;
        }
        await route.fulfill({ response });
      });

      const queueKey = `clip.error.v2.${engine}.${E2E_PROJECT_ID}`;
      const state = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), queueKey);

      async function ready() {
        const deadline = Date.now() + 15000;
        while (!(await page.evaluate(() => window.ready === true || window.bootError))) {
          if (Date.now() > deadline) throw new Error("boot timeout");
          await delay(20);
        }
        assert.equal(await page.evaluate(() => window.bootError), undefined);
      }

      async function reset() {
        offline = false;
        held = null;
        loseResponse = false;
        mock.mode = { status: 200 };
        await page.goto(`${base}/${engine}/index.html`);
        await ready();
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await ready();
        await delay(100);
      }

      async function fire(message, stack = `TypeError: ${message}\n    at run (js/plugins/Example.js:12:4)`) {
        assert.equal(await page.evaluate(([m, s]) => fire(m, s), [message, stack]), false);
      }

      async function empty() {
        const deadline = Date.now() + 15000;
        while (true) {
          const s = await state();
          if (s && s.reports.length === 0) return;
          if (Date.now() > deadline) throw new Error("queue not empty");
          await delay(20);
        }
      }

      async function check(name, fn) {
        t.signal.throwIfAborted();
        await t.test(`${engine}: ${name}`, async () => {
          const start = attempts.length;
          await fn();
          checks.push({ engine, name, result: "passed", attempts: attempts.length - start });
        });
      }

      await check("zero-config install, production schema, engine context, breadcrumbs, nonblocking notice", async () => {
        await reset();
        const before = attempts.length;
        await page.locator("#focus").focus();
        await page.evaluate(() => {
          setTimeout(function actualScriptError() {
            throw new TypeError("real script failure");
          }, 0);
        });
        await until(() => attempts.length === before + 1, "real script event");
        await empty();
        const r = attempts.at(-1);
        assert.equal(r.status, 200, JSON.stringify(r.validationError));
        assert.equal(r.schemaValid, true);
        assert.equal(r.path, `/api/${E2E_PROJECT_ID}/envelope/`);
        assert.equal(r.sentryEvent.sdk.name, `clip.${engine}`);
        assert.ok(r.envelopeSessions.some((s) => s.status === "errored"), "Error envelope should include errored session item");
        assert.ok(mock.sessions.some((s) => s.session.init === true && s.session.status === "ok" && s.session.attrs?.release === E2E_GAME_VERSION), "Startup session should be recorded");
        assert.equal(r.report.engine, engine);
        assert.equal(r.report.gameVersion, E2E_GAME_VERSION);
        assert.equal(r.report.occurrences, 1);
        assert.equal(r.report.externalRevision, 1);
        assert.match(r.report.reporterId, /^[a-f0-9]{32}$/);
        assert.ok(Array.isArray(r.report.breadcrumbs) && r.report.breadcrumbs.length >= 2);
        if (engine === "tyrano") {
          assert.equal(r.report.engineVersion, "520");
          assert.equal(r.report.context.scenario, "chapter01.ks");
          assert.equal(r.report.context.label, "arrival");
          assert.equal(r.report.context.tagName, "eval");
          assert.equal(r.report.context.line, 14);
          assert.ok(r.report.breadcrumbs.some((b) => b.category === "tag" && b.message.includes("[jump]")));
        } else {
          assert.equal(r.report.context.makerName, "MZ");
          assert.equal(r.report.context.scene, "Scene_Map");
          assert.equal(r.report.context.mapId, 7);
          assert.equal(r.report.context.mapName, "森の入口");
          assert.equal(r.report.context.eventId, 4);
          assert.ok(r.report.breadcrumbs.some((b) => b.category === "scene" && b.message.includes("Scene_Map")));
          assert.ok(r.report.breadcrumbs.some((b) => b.category === "map" && b.message.includes("森の入口")));
          assert.ok(r.report.breadcrumbs.some((b) => b.category === "event" && b.message.includes("Event 4")));
        }
        assert.equal(await page.locator("[role=status]").count(), 1);
        assert.equal(
          await page.locator("[role=status]").evaluate((el) => getComputedStyle(el).pointerEvents),
          "none",
        );
        assert.equal(await page.evaluate(() => document.activeElement.id), "focus");
      });

      if (engine === "tyrano") {
        await check("TYRANO.kag.error hook captures scenario errors without suppressing original handler", async () => {
          await reset();
          const before = attempts.length;
          await page.evaluate(() => {
            TYRANO.kag.error("シナリオタグの指定が不正です");
          });
          await until(() => attempts.length === before + 1, "kag.error report");
          await empty();
          const r = attempts.at(-1);
          assert.equal(r.status, 200);
          assert.equal(r.schemaValid, true);
          assert.ok(r.report.error.message.includes("シナリオタグの指定が不正です"));
          assert.deepEqual(await page.evaluate(() => window.kagErrors), ["シナリオタグの指定が不正です"]);
        });
      }

      await check("privacy masking across message, stack, context, and userAgent while preserving relative paths", async () => {
        await reset();
        const before = attempts.length;
        const message =
          "C:\\Users\\windows-user\\game\\main.js /Users/mac-user/game/main.js /home/linux-user/game/main.js 192.168.0.1 [2001:db8::1] js/plugins/Relative.js";
        await page.evaluate((msg) => {
          const error = makeError(
            msg,
            `TypeError: ${msg}\n    at x (C:\\Users\\stack-user\\game\\event.js:1:2)\n    at y (js/plugins/Relative.js:4:8)`,
          );
          dispatchEvent(new ErrorEvent("error", { error, message: msg, filename: "main.js", lineno: 1, colno: 2 }));
        }, message);
        await until(() => attempts.length === before + 1, "masked report");
        await empty();
        const r = attempts.at(-1).report;
        const all = JSON.stringify(r);
        for (const secret of ["windows-user", "mac-user", "linux-user", "stack-user", "ua-user", "192.168.0.1", "10.1.2.3", "2001:db8"]) {
          assert.ok(!all.includes(secret), "leaked " + secret);
        }
        assert.ok(r.error.stack.includes("js/plugins/Relative.js"));
        assert.ok(all.includes("[USER]"));
        assert.ok(all.includes("[IP]"));
      });

      await check("unhandled rejection and resource error exclusion", async () => {
        await reset();
        const before = attempts.length;
        await page.evaluate(() => {
          Promise.reject(new RangeError("unhandled actual rejection"));
          Promise.reject({ playerName: "NEVER_SEND_PLAYER_DATA" });
          const img = new Image();
          img.src = "/missing.png";
          document.body.appendChild(img);
        });
        await until(() => attempts.length === before + 2, "rejections");
        await empty();
        await delay(150);
        assert.equal(attempts.length, before + 2);
        assert.ok(!JSON.stringify(attempts.at(-1).report).includes("NEVER_SEND_PLAYER_DATA"));
      });

      await check("offline queue cap 20, dedup occurrences, and replay on next launch", async () => {
        await reset();
        const before = attempts.length;
        offline = true;
        await context.setOffline(true);
        await fire("pending-dup");
        await fire("pending-dup");
        await fire("pending-dup");
        for (let i = 1; i <= 22; i++) await fire(`offline-${i}`);
        await delay(100);
        const saved = await state();
        assert.equal(saved.reports.length, 20);
        assert.ok(!JSON.stringify(saved).includes("clip_tok_"));
        offline = false;
        await context.setOffline(false);
        await page.reload();
        await ready();
        await until(() => attempts.length === before + 20, "offline queue replay");
        await empty();
      });

      await check("64KiB payload bound enforced cleanly", async () => {
        await reset();
        const before = attempts.length;
        await fire("あ".repeat(25000), "TypeError: long\n" + "    at a (js/plugins/Long.js:1:1)\n".repeat(1000));
        await until(() => attempts.length === before + 1, "bounded report");
        await empty();
        const rec = attempts.at(-1);
        assert.equal(rec.status, 200);
        assert.ok(rec.bytes <= 65536);
      });

      await page.clock.install();
      await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
      await check("sent recurrence batches at 60s and updates revision cleanly", async () => {
        await reset();
        const before = attempts.length;
        await fire("batched");
        await until(() => attempts.length === before + 1, "first batched");
        await empty();
        const id = attempts.at(-1).report.externalId;
        await fire("batched");
        await fire("batched");
        await page.clock.runFor(59999);
        await delay(50);
        assert.equal(attempts.length, before + 1);
        await page.clock.runFor(1);
        await until(() => attempts.length === before + 2, "batched update");
        await empty();
        const rec = attempts.at(-1);
        assert.equal(rec.report.externalId, id);
        assert.equal(rec.report.externalRevision, 3);
        assert.equal(rec.report.occurrences, 3);
        assert.equal(rec.acceptance, "updated");
      });

      await context.close();
    }

    const realContext = await browser.newContext({
      viewport: { width: 1000, height: 700 },
      serviceWorkers: "block",
    });
    const realPage = await realContext.newPage();
    await realContext.route("https://clip.releasekit.example.com/**", async (route) => {
      const response = await route.fetch({
        url: base + new URL(route.request().url()).pathname,
        maxRedirects: 0,
        maxRetries: 0,
      });
      await route.fulfill({ response });
    });

    await t.test("rpgmaker-real: official MZ 1.0.0 PluginManager.setup zero-config & Graphics.printError", async () => {
      await realPage.goto(`${base}/rpgmaker-real/index.html`);
      const deadline = Date.now() + 15000;
      while (!(await realPage.evaluate(() => window.ready === true || window.bootError))) {
        if (Date.now() > deadline) throw new Error("real MZ boot timeout");
        await delay(20);
      }
      assert.equal(await realPage.evaluate(() => window.bootError), undefined);

      const installed = await realPage.evaluate(() => ({
        scripts: PluginManager._scripts,
        params: PluginManager.parameters("ClipErrorCollector"),
        makerName: Utils.RPGMAKER_NAME,
        makerVersion: Utils.RPGMAKER_VERSION,
        wrapped: Graphics.printError !== window.originalPrintError,
      }));
      assert.deepEqual(installed.scripts, ["ClipErrorCollector"]);
      assert.deepEqual(installed.params, {});
      assert.equal(installed.makerName, "MZ");
      assert.equal(installed.makerVersion, "1.0.0");
      assert.equal(installed.wrapped, true);

      const before = attempts.length;
      await realPage.evaluate(() => {
        window.firePrintError("real MZ 1.0.0 error", "TypeError: real MZ 1.0.0 error\n    at Game_Interpreter.command355 (js/plugins/Quest.js:42:9)");
      });
      await until(() => attempts.length === before + 1, "real MZ printError report");
      const rec = attempts.at(-1);
      assert.equal(rec.status, 200, JSON.stringify(rec.validationError));
      assert.equal(rec.schemaValid, true);
      assert.equal(rec.report.engine, "rpgmaker");
      assert.equal(rec.report.engineVersion, "1.0.0");
      assert.equal(rec.report.context.makerName, "MZ");
      assert.equal(rec.report.gameVersion, E2E_GAME_VERSION);
      assert.ok(await realPage.locator("#errorPrinter").isVisible());
      assert.ok((await realPage.locator("#errorMessage").innerText()).includes("real MZ 1.0.0 error"));
      checks.push({ engine: "rpgmaker-real", name: "official MZ 1.0.0 zero-config", result: "passed" });
    });

    await realContext.close();
    status = "passed";
  } catch (err) {
    failure = err;
    throw err;
  } finally {
    if (browser) await browser.close();
    await mock.close();
    await writeFile(
      resolve(artifacts, "results.json"),
      JSON.stringify({ status, checks, attemptsCount: attempts.length, failure: failure?.stack }, null, 2),
    );
  }
});
