import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { array, boolean, constantFrom, defaultSeed, email, filter, forAll, integer, map, nat, record,
  string, tuple, unicodeString, urlPath, uuid } from "../arb.mjs";

// Bundle in memory. Select private declarations without booting Cloudflare or a browser.
const account = fileURLToPath(new URL("../../../apps/account/", import.meta.url));
function section(file, start, end) {
  const text = readFileSync(account + file + ".ts", "utf8");
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, file + ": " + start);
  return text.slice(from, to);
}
const core = (name, ...args) => section("worker/core/" + name, ...args);
const source = `
  export * from "./shared/auth-return-path";
  export * from "./shared/mcp-scopes";
  export * from "./shared/permissions";
  export * from "./shared/work-languages";
  export * from "./shared/tracking";
  export * from "./shared/theme";
  export * from "./shared/settings-navigation";
  export * from "./worker/core/request-telemetry";
  export * from "./worker/core/work-languages";
  export * from "./worker/core/internal-nav";
  export * from "./worker/core/resource-id";
  export * from "./worker/core/bounded-json";
  export * from "./worker/core/oauth";
  export * from "./worker/core/permissions";
  export * from "./worker/core/http";
  import { z } from "zod";
  import { ACCOUNT_ORIGIN, readWorkContext } from "@service-arito/brand";
  import { versionedMediaUrl } from "./shared/media";
  import { PAGE_SIZE } from "./shared/list-page";
  ${core("internal-sso", "function mediaUrl", "function sessionAccount")}
  import { ApiError } from "./worker/core/http";
  ${section("worker/routes/circles", "function pageOffset", "\n}") + "\n}"}
  export function workQuery(c, circleId, raw) {
    const offset = pageOffset(raw);
    ${section("worker/routes/circles", "const query = c.env.DB.prepare(", "]))")}]));
    return query;
  }
  ${core("invitations", "export const invitationTokenSchema", "export async function invitationIdForToken")}
  ${core("crypto", "export function normalizeEmail", "export function displayNameFromEmail")}
  ${section("worker/routes/invitations", "function unavailableReason", "function canViewInvitationIcon")}
  ${section("src/lib/work-context", "function parseWorkContext", "function circleProblem")}
  ${core("webauthn", "const passkeyRegistrationSupportedAlgorithmIDs", ";")};
  ${core("webauthn", "export function registrationOptions", "\n}") + "\n}"}
  const appAuthConfig = c => c;
  const isoBase64URL = { toBuffer: value => Buffer.from(value, "base64url") };
  ${core("webauthn", "export function verifyPasskeyRegistration", "type RegistrationInfo")}
  const generateRegistrationOptions = options => options;
  const verifyRegistrationResponse = options => options;
  ${section("worker/routes/integrations", "const FOLDED_AUTHORIZATION_PARAMETERS", "function authorizationRequest")}
  export { unfoldedAuthorizationQuery };
  export { workSummary, unavailableReason, parseWorkContext };
`;
const result = await build({
  stdin: { contents: source, resolveDir: account, loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm",
  alias: { "@service-arito/brand": account + "../../packages/brand/src" },
  plugins: [{
    name: "http-declarations",
    setup(builder) {
      builder.onLoad({ filter: /worker[/\\]core[/\\]http\.ts$/ }, () => ({
        loader: "ts", contents: [
          'import { deleteCookie, getCookie, setCookie } from "hono/cookie";',
          'import { isTheme } from "../../shared/theme";',
          core("http", "export class ApiError", "\n}") + "\n}",
          core("http", "export const SESSION_COOKIE", "export function redirectToErrorPage"),
        ].join("\n"),
      }));
    },
  }],
});
const api = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64"));

test("arb: deterministic generation, async shrinking through maps and filters", async () => {
  const input = record({ list: array(map(filter(nat(100), x => x <= 80), x => x * 2)) });
  const replay = async () => {
    const seen = [];
    await forAll(input, value => { seen.push(value); }, { seed: 42 });
    return seen;
  };
  assert.deepEqual(await replay(), await replay());
  await assert.rejects(forAll(input, async ({ list }) => list.length < 2, { seed: 42 }),
    error => {
      assert.deepEqual(error.shrunk, { list: [0, 0] });
      return error.seed === 42 && error.run > 0 && !!error.error && error.original.list.length >= 2;
    });
  await assert.rejects(forAll(integer(-100, 100), n => Math.abs(n) < 9, { seed: 1 }),
    error => Math.abs(error.shrunk) === 9);
  const previousSeed = process.env.PBT_SEED;
  try {
    for (const bad of ["", "   ", "1.5", "1e4", "NaN"]) {
      process.env.PBT_SEED = bad;
      assert.throws(() => defaultSeed(), RangeError);
    }
    process.env.PBT_SEED = " 42 ";
    assert.equal(defaultSeed(), 42);
  } finally {
    if (previousSeed === undefined) delete process.env.PBT_SEED;
    else process.env.PBT_SEED = previousSeed;
  }
});

// Each predicate runs against production first. The named regression must
// independently trip an assertion with the same input distribution.
function property(name, input, check, mutation) {
  test(name, async () => {
    await forAll(input, value => check(api, value));
    await assert.rejects(forAll(input, value => check({ ...api, ...mutation }, value)),
      failure => failure.error?.code === "ERR_ASSERTION");
  });
}
const id = uuid();
const word = string({ minLength: 1, maxLength: 16 });

// fb6f1eca 52f8db50 46e8ae2f 3cea106f: keep the validated destination through selection.
const controlCode = constantFrom(...Array.from({ length: 33 }, (_, i) => i), 127);
property("F1 fb6f1eca 52f8db50 46e8ae2f 3cea106f return path", tuple(urlPath(), id, id, controlCode, integer(2049, 2120)),
  (a, [path, circle, work, ctrl, overLen]) => {
    const target = "/app" + path + "?circle=" + circle + "&work=" + work + "#details";
    const parsed = a.parseAuthReturnPath(target);
    assert.equal(parsed, target);
    assert.equal(a.parseAuthReturnPath(parsed), parsed);
    assert.equal(a.isOutsideAppPath(target), false);
    assert.equal(a.parseAuthReturnPath("https://example.test" + path), null);
    assert.equal(a.parseAuthReturnPath("//example.test" + path), null);
    assert.equal(a.parseAuthReturnPath("/app\\" + path.slice(1)), null);
    assert.equal(a.parseAuthReturnPath("/\\" + path), null);
    assert.equal(a.parseAuthReturnPath("/app" + String.fromCharCode(ctrl) + path), null);
    assert.equal(a.parseAuthReturnPath("/" + "a".repeat(overLen - 1)), null);
    for (const prefix of ["/api", "/oauth", "/integration/v1", "/mcp"])
      assert.ok(a.isOutsideAppPath(prefix + path));
  }, { parseAuthReturnPath: value => value.split("?")[0] });

// f541b8f1 e8797972 880d2e08: never substitute a write scope for its read scope.
property("F2 f541b8f1 e8797972 880d2e08 MCP scope projection", array(constantFrom(...api.ACCOUNT_MCP_SCOPES)),
  (a, scopes) => {
    for (const scope of scopes) {
      assert.equal(a.readScopeForWrite(scope), scope.endsWith(".write") ? scope.replace(".write", ".read") : null);
      assert.equal(a.isAccountMcpScope(scope + ".unknown"), false);
    }
    assert.equal(a.requiresReauthentication(scopes), scopes.some(s => /^(security\.|bot_mail\.)|\.write$/.test(s)));
    // Approval requires the corresponding read scope before circle selection.
    const grants = scopes.flatMap(s => [s, ...(s.endsWith(".write") ? [s.replace(".write", ".read")] : [])]);
    assert.equal(a.needsCircleSelection(grants), scopes.some(s => /^(circles|integrations|links|banners|changelogs|clip)\./.test(s)));
  }, { requiresReauthentication: () => false });

// f381bd66 f541b8f1: member permissions come from the selected groups only; admin excludes circle.delete; comic/legacy clip stay hidden.
property("F2 f381bd66 f541b8f1 roles", array(constantFrom(...api.PERMISSIONS)), (a, group) => {
  assert.deepEqual(a.permissionsForRole("member", group), new Set(group));
  assert.equal(a.ADMIN_DEFAULT_PERMISSIONS.includes("circle.delete"), false);
  const withoutDelete = group.filter(p => p !== "circle.delete");
  const adminPerms = a.permissionsForRole("admin", withoutDelete);
  assert.equal(adminPerms.has("circle.delete"), false);
  for (const p of withoutDelete) assert.equal(adminPerms.has(p), true);
  assert.deepEqual(a.permissionsForRole("owner", group), new Set(a.PERMISSIONS));
  for (const p of a.COMIC_PERMISSIONS) {
    assert.equal(a.isVisiblePermission(p), false);
    assert.equal(a.isIntegrationPermission(p), false);
    assert.equal(a.CIRCLE_INTEGRATION_PERMISSIONS.includes(p), false);
  }
  for (const p of a.LEGACY_CLIP_PERMISSIONS) assert.equal(a.isVisiblePermission(p), false);
}, { permissionsForRole: () => new Set(api.PERMISSIONS) });

function response(data, sizes, declared) {
  const stream = new ReadableStream({ start(controller) {
    let offset = 0;
    for (const size of sizes) {
      if (offset >= data.length) break;
      controller.enqueue(data.slice(offset, offset + size));
      offset += size;
    }
    if (offset < data.length) controller.enqueue(data.slice(offset));
    controller.close();
  } });
  return new Response(stream, { headers: { "Content-Length": String(declared) } });
}
const chunks = array(integer(1, 12), { minLength: 1, maxLength: 12 });
// 5ccbf57d 1e56e09b 33b437f8: count bytes across chunks independently of declared size.
property("F3 5ccbf57d 1e56e09b 33b437f8 byte limits", tuple(unicodeString(), chunks), async (a, [text, sizes]) => {
  const data = new TextEncoder().encode(JSON.stringify({ text }));
  const length = data.length;
  assert.deepEqual(await a.readBoundedJson(response(data, sizes, length), length), { text });
  for (const [declared, limit] of [[1, length - 1], [length + 1, length]])
    await assert.rejects(a.readBoundedJson(response(data, sizes, declared), limit), { code: "PAYLOAD_TOO_LARGE" });
}, { readBoundedJson: message => message.json() });

// 1e56e09b: malformed bytes and interruptions are separate failures.
property("F3 1e56e09b UTF-8 and abort", tuple(chunks, integer(245, 255)), async (a, [sizes, bad]) => {
  const input = response(Uint8Array.of(34, bad, 34), sizes, 3);
  await assert.rejects(a.readBoundedJson(input, 3), { code: "INVALID_JSON" });
  assert.equal(input.body.locked, false);
  const controller = new AbortController();
  const pending = new Response(new ReadableStream({}));
  const reading = a.readBoundedJson(pending, 8, controller.signal);
  controller.abort();
  await assert.rejects(reading, { code: "JSON_READ_ABORTED" });
  assert.equal(pending.body.locked, false);
  await assert.rejects(a.readBoundedJson(new Response("[]"), 2, AbortSignal.abort()), { code: "JSON_READ_ABORTED" });
}, { readBoundedJson: message => message.json() });

// eae1fe6f 712e42e5: canonical settings must round-trip without losing locale identity.
const locales = api.WORK_LANGUAGE_OPTIONS.map(o => o.locale);
property("F4 eae1fe6f 712e42e5 canonical locales", tuple(nat(locales.length - 1), integer(1, 20)),
  (a, [start, length]) => {
    const selected = [...locales.slice(start), ...locales.slice(0, start)].slice(0, length);
    const primaryLocale = selected[0];
    const parse = list => a.workLanguageSettingsSchema.safeParse({ primaryLocale, locales: list });
    assert.deepEqual(parse(selected.map(x => " " + x.toUpperCase() + " ")).data, { primaryLocale, locales: selected });
    assert.equal(parse([...selected, primaryLocale.toUpperCase()]).success, false);
    assert.equal(parse(selected.slice(1)).success, false);
    const rotated = [...locales.slice(start), ...locales.slice(0, start)];
    assert.equal(parse(rotated.slice(0, 20)).success, true);
    assert.equal(parse(rotated.slice(0, 21)).success, false);
    assert.throws(() => a.canonicalWorkLocale(primaryLocale + "_bad"), RangeError);
    assert.equal(a.workLanguageLabel(primaryLocale), a.WORK_LANGUAGE_OPTIONS[start].label);
  }, { workLanguageLabel: () => null });

// 7d040968 051f37aa aad12d18: synthetic upload credentials must not reach telemetry.
property("F5 7d040968 051f37aa aad12d18 event scrubbing", tuple(id, email(), constantFrom("token", "code", "state", "invitation", "sentry_key")),
  (a, [secret, address, key]) => {
    const url = "https://example.test/uploads/domain/demo?" + key + "=" + secret;
    const event = a.sanitizeSentryEvent({ urls: [url], request: { url, data: { address }, cookies: { secret },
      headers: { Authorization: secret, Cookie: secret, Accept: "text/plain" } } });
    assert.equal(event.request.headers.Accept, "text/plain");
    assert.ok(!JSON.stringify(event).includes(secret));
    assert.ok(!JSON.stringify(event).includes(address));
    assert.ok(!a.redactSensitiveUrl(url).includes(secret));
    assert.ok(!a.redactSensitivePath("/invite/" + secret).includes(secret));
  }, { sanitizeSentryEvent: event => event });

// 7d040968: only uncredentialed MCP discovery skips instrumentation.
property("F5 7d040968 request telemetry", tuple(id, boolean()), (a, [key, sent]) => {
  const request = new Request("https://example.test/mcp", { headers: sent ? { Authorization: key } : {} });
  assert.equal(a.isPublicUninstrumentedRequest(request), !sent);
}, { isPublicUninstrumentedRequest: () => true });

// 06ca5053 670bd9d1: clearing one transient cookie must preserve the other response headers.
property("F6 06ca5053 670bd9d1 cookie coexistence", tuple(id, boolean()), (a, [value, first]) => {
  const headers = new Headers();
  const context = {
    req: { raw: new Request("https://example.test/"), header: () => undefined },
    header(name, content, options) {
      if (options?.append) headers.append(name, content);
      else headers.set(name, content);
    },
  };
  if (first) a.clearOAuthCookie(context);
  a.writeSessionCookie(context, value, 600);
  if (!first) a.clearOAuthCookie(context);
  const cookies = headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.some(c => c.startsWith(a.SESSION_COOKIE + "=" + value + ";")));
  assert.ok(cookies.some(c => c.startsWith(a.OAUTH_COOKIE + "=") && c.includes("Max-Age=0")));
}, { clearOAuthCookie() {} });

// f555efd4: a connector may fold authorization parameters into resource.
property("F6 f555efd4 folded MCP resource", tuple(word, id), (a, [client, state]) => {
  const canonicalMcp = "https://kit.selfhost.example/mcp";
  const nested = new URLSearchParams({ client_id: client, state });
  const query = "?" + new URLSearchParams({ resource: canonicalMcp + "?" + nested });
  const unfolded = new URLSearchParams(a.unfoldedAuthorizationQuery(query, canonicalMcp));
  assert.equal(unfolded.get("resource"), canonicalMcp);
  assert.deepEqual(unfolded.getAll("client_id"), [client]);
  assert.deepEqual(unfolded.getAll("state"), [state]);
}, { unfoldedAuthorizationQuery: query => query });

// f555efd4: provider parameters survive authorization URL serialization.
property("F6 f555efd4 OAuth parameters", tuple(constantFrom("github", "google", "discord"), word),
  async (a, [provider, client]) => {
    const prefix = provider.toUpperCase();
    const env = { APP_ORIGIN: "https://example.test", [prefix + "_CLIENT_ID"]: client, [prefix + "_CLIENT_SECRET"]: "fixture" };
    const { url, state } = await a.createOAuthAuthorization(env, provider);
    assert.equal(url.searchParams.get("state"), state);
    assert.equal(url.searchParams.get("client_id"), client);
    assert.equal(url.searchParams.get("redirect_uri"), env.APP_ORIGIN + "/api/v1/auth/oauth/" + provider + "/callback");
    assert.equal(url.searchParams.has("client_secret"), false);
  }, { createOAuthAuthorization: () => ({ url: new URL("https://example.test"), state: "fixture" }) });

// f0748857 670bd9d1: keep explicit resource identities across service summaries.
property("F6 f0748857 670bd9d1 resource and SSO navigation", tuple(id, id, urlPath(), nat()),
  (a, [circle, work, path, time]) => {
    assert.equal(a.resourceId("work", work), work);
    assert.throws(() => a.resourceId("work", work + "!"), { code: "WORK_NOT_FOUND" });
    assert.equal(a.safeInternalNavHref(path), path);
    assert.equal(a.safeInternalNavHref("http://example.test" + path), null);
    const summary = a.workSummary({ id: work, circle_id: circle, icon_key: "fixture", updated_at: time }, "https://kit.selfhost.example");
    const url = new URL(summary.iconUrl);
    assert.equal(url.origin, "https://kit.selfhost.example");
    assert.equal(url.pathname, "/api/v1/circles/" + circle + "/works/" + work + "/icon");
    assert.equal(url.searchParams.get("v"), String(time));
  }, { resourceId: () => null });

// 5d8b225d: observe the actual registration options at the library boundary.
property("F7 5d8b225d registration algorithm policy", tuple(email(), word, integer(-300, 10)),
  (a, [address, name, algorithm]) => {
    const options = a.registrationOptions({ rpName: name, rpId: "example.test" },
      { webauthn_user_id: "ZGVtbw", email: address }, name);
    assert.equal(options.userName, address);
    assert.deepEqual(options.supportedAlgorithmIDs, [-8, -7, -257]);
    const verification = a.verifyPasskeyRegistration({ rpId: "example.test" }, {}, name);
    assert.deepEqual(verification.supportedAlgorithmIDs, options.supportedAlgorithmIDs);
    assert.equal(verification.supportedAlgorithmIDs.includes(algorithm), [-8, -7, -257].includes(algorithm));
  }, { registrationOptions: (_, user) => ({ userName: user.email, supportedAlgorithmIDs: [] }) });

// 880d2e08 98e1c1ab: an invitation is bound to both email and exact domain (no suffix spoofing).
property("F7 880d2e08 98e1c1ab invitation", tuple(email(), string({ minLength: 43, maxLength: 43 }), word),
  (a, [email, token, prefix]) => {
    const address = a.normalizeEmail(" " + email.toUpperCase() + " ");
    assert.equal(address, email.toLowerCase());
    const [local, domain] = address.split("@");
    const invite = { revoked_at: null, expires_at: null, max_uses: null, seat_limit: null, target_email: address };
    assert.equal(a.unavailableReason(invite, email, [domain], null), null);
    assert.equal(a.unavailableReason(invite, email.toUpperCase(), [domain], null), null);
    assert.equal(a.unavailableReason(invite, email, ["other.invalid"], null), "email_domain_mismatch");
    for (const spoofed of [prefix + domain, prefix + "-" + domain, prefix + "." + domain]) {
      const openInvite = { ...invite, target_email: null };
      assert.equal(a.unavailableReason(openInvite, local + "@" + spoofed, [domain], null), "email_domain_mismatch");
    }
    assert.equal(a.unavailableReason(invite, "x" + email, [domain], null), "email_mismatch");
    assert.ok(a.isInvitationToken(token));
    assert.ok(!a.isInvitationToken(token.slice(1)));
  }, { unavailableReason: () => null });

// 7ef4db95 f5e8e58c 75e95104: preserve explicit context, never substitute another work.
property("F8 7ef4db95 f5e8e58c 75e95104 context", tuple(id, id), (a, [circle, work]) => {
  const route = "/app/circles/" + circle + "/works/" + work;
  assert.equal(JSON.stringify(a.parseWorkContext(route)), JSON.stringify(a.parseWorkContext(route + "?view=all")));
  assert.deepEqual(a.parseWorkContext(route), { circleId: circle, workId: work, source: undefined });
  assert.equal(a.parseWorkContext(route + "?work=other"), null);
  assert.equal(a.parseWorkContext(route + "?circle=" + circle + "&circle=" + circle), null);
}, { parseWorkContext: () => null });

// 75e95104 (pagination a95026af): a selected circle remains the list query boundary at every offset.
property("F8 75e95104 list page", tuple(id, nat(70)), (a, [circleId, offset]) => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE works(id, circle_id, status, name, icon_key, primary_locale,
      enabled_locales_json, created_at, updated_at)`);
    const insert = db.prepare("INSERT INTO works(id,circle_id,status,name) VALUES (?,?,?,?)");
    const rows = Array.from({ length: 73 }, (_, i) => String(i).padStart(3, "0"));
    for (const row of rows.toReversed()) insert.run(row, circleId, "active", "same");
    insert.run("000", "other", "active", "first");
    insert.run("001", circleId, "inactive", "first");
    const DB = { prepare: sql => ({ bind: (...args) => db.prepare(sql).all(...args) }) };
    const query = raw => a.workQuery({ env: { DB } }, circleId, raw);
    const page = query(String(offset));
    assert.ok(page.length <= 50);
    assert.deepEqual(page.map(row => row.id), rows.slice(offset, offset + 50));
    assert.throws(() => query("-" + (offset + 1)), { code: "INVALID_OFFSET" });
    assert.throws(() => query(offset + ".5"), { code: "INVALID_OFFSET" });
    assert.throws(() => query("bad" + offset), { code: "INVALID_OFFSET" });
  } finally {
    db.close();
  }
}, { workQuery: () => [] });

// 7ef4db95 f5e8e58c (developer isolation 082b7993): context changes must not expose developer screens or alter theme values.
property("F8 7ef4db95 f5e8e58c settings and theme", tuple(id, boolean(), constantFrom("light", "dark", "system")),
  (a, [circleId, withWork, theme]) => {
    const target = { circleId, workId: withWork ? circleId : null };
    const developer = a.SETTINGS_SCREENS.filter(s => s.developerOnly);
    assert.ok(developer.length);
    for (const screen of developer)
      assert.equal(a.settingsScreenAvailable(screen, target, new Set(a.PERMISSIONS), false), false);
    assert.ok(a.isTheme(theme));
    assert.ok(!a.isTheme(theme + circleId));
  }, { settingsScreenAvailable: () => true });
