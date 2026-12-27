import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCore, origins } from "./destination.mjs";

const { normalizeDestinationUrl } = loadCore("packages/li1-core/src/links.ts");

test("rejects reserved IPv4, multicast, local translations and private IPv4 inside IPv6", () => {
  for (const host of [
    "192.0.0.1", "198.18.0.1", "198.19.255.254", "[64:ff9b::93.184.216.34]",
    "[::ffff:192.0.0.1]", "[::ffff:0:192.0.0.1]", "[2002:c000:0001::]",
    "224.0.0.1", "240.0.0.1", "255.255.255.255", "[ff02::1]",
    "[::127.0.0.1]", "[::169.254.169.254]", "[::10.0.0.1]", "[::1.1.1.1]",
    "[::ffff:224.0.0.1]", "[::ffff:0:127.0.0.1]", "[64:ff9b::127.0.0.1]",
    "[64:ff9b:1::1.1.1.1]", "[2002:7f00:0001::]", "[2002:a9fe:a9fe::]",
    "[2001:0000:4136:e378:8000:63bf:3fff:fdd2]",
  ]) {
    assert.throws(() => normalizeDestinationUrl("https://" + host, origins), {
      status: 422, code: "INVALID_DESTINATION_URL",
    }, host);
  }
});

test("allows public IPv4 and IPv6 including mapped, translated and 6to4 addresses", () => {
  for (const host of [
    "93.184.216.34", "1.1.1.1", "223.255.255.255", "[2606:4700:4700::1111]",
    "[2001:4860:4860::8888]", "[2606:2800:220:1:248:1893:25c8:1946]",
    "[::ffff:1.1.1.1]", "[::ffff:0:1.1.1.1]", "192.0.1.1", "198.20.0.1", "[2002:101:101::]",
  ]) {
    const url = "https://" + host + "/path";
    assert.equal(normalizeDestinationUrl(url, origins), new URL(url).href);
  }
});

test("blocks both configured link hosts regardless of case, trailing dots or port", () => {
  for (const host of ["S.selfhost.example.:443", "links.selfhost.example:8080"]) {
    assert.throws(() => normalizeDestinationUrl("https://" + host, origins), { code: "LI1_DESTINATION_NOT_ALLOWED" });
  }
});

test("service links require the configured origin for each source", async () => {
  const { issueServiceLink } = loadCore("packages/li1-core/src/link-sources.ts");
  for (const [source, issuanceId, destinationUrl] of [
    ["banner", "work:ja", "https://b.selfhost.example/public/v1/works/work/banners.json?locale=ja"],
    ["logset", "1234567890123456", "https://l.selfhost.example/p/1234567890123456"],
  ]) {
    const input = { source, issuanceId, destinationUrl, circleId: "circle", workId: "work" };
    const row = { circle_id: "circle", work_id: "work", destination_url: destinationUrl, source, code: "abc" };
    const db = { prepare: () => ({ bind: () => ({ first: async () => row }) }) };
    const issued = await issueServiceLink({ ...origins, db }, input);
    assert.equal(issued.fixedUrl, "https://s.selfhost.example/abc");
    await assert.rejects(issueServiceLink({ ...origins, db }, {
      ...input, destinationUrl: destinationUrl.replace(".selfhost.", ".other."),
    }), { code: "VALIDATION_ERROR" });
  }
});
