import assert from "node:assert/strict";
import test from "node:test";
import { loadCore } from "../../li1/tests/destination.mjs";

const {
  normalizeLocale, normalizeDestinationUrl, normalizeBannerName, normalizeDisplay,
  publicWorkUrl, circleForPermission, circleScopeForPermission,
} = loadCore("packages/banner-core/src/banner-shared.ts");

test("canonical locales and encoded work IDs stay within one public route", () => {
  assert.equal(normalizeLocale(" zh-hant-tw "), "zh-Hant-TW");
  for (const locale of [" ", "en_US", "en-x-" + "a-".repeat(29) + "a"]) {
    assert.throws(() => normalizeLocale(locale), { status: 422, code: "INVALID_LOCALE" });
  }
  assert.equal(publicWorkUrl({ publicOrigin: "https://example.org" }, "a/b?", " en-us "),
    "https://example.org/public/v1/works/a%2Fb%3F/banners.json?locale=en-US");
});

test("public web destinations default to HTTPS and reject credentials and private hosts", () => {
  assert.equal(normalizeDestinationUrl(" Example.org "), "https://example.org/");
  assert.equal(normalizeDestinationUrl("https://example.org/a"), "https://example.org/a");
  assert.equal(normalizeDestinationUrl("http://example.org"), "http://example.org/");
  for (const url of ["ftp://example.org", "https://localhost", "https://10.0.0.1", "https://a@example.org"]) {
    assert.throws(() => normalizeDestinationUrl(url), { status: 422, code: "INVALID_DESTINATION_URL" });
  }
});

test("names count Unicode code points after trimming and reject embedded controls", () => {
  const name = "🌱".repeat(50);
  assert.equal(normalizeBannerName(" " + name), name);
  assert.equal(normalizeBannerName("  "), null);
  for (const invalid of [name + "x", "a\nb"]) {
    assert.throws(() => normalizeBannerName(invalid), { status: 422, code: "INVALID_BANNER_NAME" });
  }
});

test("display accepts open bounds and strictly increasing integer timestamps", () => {
  const display = (priority, startsAt = null, endsAt = null) => normalizeDisplay({ priority, startsAt, endsAt });
  assert.deepEqual(display(0), { priority: 0, startsAt: null, endsAt: null });
  assert.deepEqual(display(9999, 0, 1), { priority: 9999, startsAt: 0, endsAt: 1 });
  for (const priority of [-1, 0.5, 10000]) {
    assert.throws(() => display(priority), { status: 422, code: "INVALID_PRIORITY" });
  }
  for (const end of [0, 1]) {
    assert.throws(() => display(1, 1, end), { status: 422, code: "INVALID_DISPLAY_PERIOD" });
  }
  assert.throws(() => display(1, 0.5), { code: "INVALID_DISPLAY_TIME" });
  assert.throws(() => display(1, null, 8640000000000001), { code: "INVALID_DISPLAY_TIME" });
});

test("work-scoped access never grants shared circle resources", () => {
  const circle = { id: "c", permissions: ["banner.view"], workScoped: true };
  const auth = { circles: [circle] };
  assert.equal(circleForPermission(auth, "c", "banner.view"), circle);
  assert.throws(() => circleForPermission(auth, "other", "banner.view"), { status: 404, code: "CIRCLE_NOT_FOUND" });
  assert.throws(() => circleForPermission(auth, "c", "banner.update"), { status: 403, code: "PERMISSION_DENIED" });
  assert.throws(() => circleScopeForPermission(auth, "c", "banner.view"), { status: 403, code: "WORK_SCOPE_RESTRICTED" });
  circle.workScoped = false;
  assert.equal(circleScopeForPermission(auth, "c", "banner.view"), circle);
});
