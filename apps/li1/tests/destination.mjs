import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { resolve } from "node:path";

export const origins = {
  shortOrigin: "https://s.selfhost.example",
  publicOrigin: "https://links.selfhost.example./",
  bannerPublicOrigin: "https://b.selfhost.example/",
  logsetPublicOrigin: "https://l.selfhost.example/",
};

export function loadCore(entry) {
  const result = buildSync({
    entryPoints: [resolve(import.meta.dirname, "../../..", entry)],
    bundle: true, platform: "node", format: "cjs", write: false,
  });
  const module = {};
  new Function("module", result.outputFiles[0].text)(module);
  return module.exports;
}

export function checkDestinations(normalize) {
  const blocked = [
    "127.0.0.1:18781/", "169.254.169.254/latest/meta-data/", "localhost/", "DEV.LOCALHOST./",
    "[::]/", "[::1]/", "[::ffff:127.0.0.1]/", "[::ffff:169.254.169.254]/", "[::ffff:c0a8:101]/",
    "[fe80::1]/", "[febf::1]/", "[fc00::1]/", "[fdff::1]/", "0.1.2.3/", "10.0.0.1/",
    "192.168.1.1/", "172.16.0.0/", "172.31.255.255/", "100.64.0.0/", "100.127.255.255/",
    "2130706433/", "0177.0.0.1/", "0x7f000001/", "127.1/", "127.1../", "2130706433../",
  ];
  for (const host of blocked) {
    assert.throws(() => normalize("http://" + host), { status: 422, code: "INVALID_DESTINATION_URL" }, host);
  }
  for (const host of ["example.com/path", "93.184.216.34/", "172.15.255.255/", "172.32.0.0/",
    "100.63.255.255/", "100.128.0.0/", "[2606:4700:4700::1111]/", "[::ffff:93.184.216.34]/"]) {
    const url = "https://" + host;
    assert.equal(normalize(url), new URL(url).href);
  }
}
