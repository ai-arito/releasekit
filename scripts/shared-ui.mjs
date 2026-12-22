import { createHash } from "node:crypto";
import { readFile, writeFile, readdir, mkdir, rm } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { SERVICE_CATALOG, SERVICE_ICON_GLYPHS, SERVICE_IDS, SERVICE_ICON_NAMES } from "../packages/brand/dist/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const names = ["brand", "ui"];
const appDirs = ["account", "li1", "banner", "clip"];
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = async (path) => JSON.parse(await readFile(resolve(root, path), "utf8"));
const command = process.argv[2] ?? "check";
async function output(path, contents, write) {
  const file = resolve(root, path);
  if (write) { await mkdir(resolve(file, ".."), { recursive: true }); await writeFile(file, contents); }
  else if (await readFile(file, "utf8") !== contents) throw new Error(`${path} is stale; run npm run shared:update`);
}
async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries
    .filter((entry) => entry.name !== "node_modules" && entry.name !== "dist")
    .map(async (entry) => entry.isDirectory() ? walk(resolve(directory, entry.name)) : [resolve(directory, entry.name)]))).flat().sort();
}
async function expectedManifests(write = false) {
  if (SERVICE_CATALOG.length !== SERVICE_IDS.length || new Set(SERVICE_CATALOG.map((item) => item.id)).size !== SERVICE_IDS.length) throw new Error("Incomplete service catalog");
  const outlines = await readJson("packages/brand/icon-outlines.json");
  if (Object.keys(outlines).sort().join() !== [...SERVICE_ICON_NAMES].sort().join()) throw new Error("Icon outline coverage differs from icon names");
  for (const service of SERVICE_CATALOG) {
    const outline = outlines[service.icon];
    if (!outline || outline.glyph !== SERVICE_ICON_GLYPHS[service.icon]) throw new Error(`Missing glyph: ${service.id}`);
    const expectedTitle = service.id === "account" ? "ReleaseKit" : `${service.name} | ReleaseKit`;
    if (service.productName !== "ReleaseKit" || service.pageTitle !== expectedTitle || service.faviconFile !== `${service.id}.svg`) throw new Error(`Inconsistent brand identity: ${service.id}`);
    const u = outline.units;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${u} ${u}"><rect width="${u}" height="${u}" rx="${Math.round(u * .22)}" fill="#111111"/><path transform="translate(${u * .1} ${u * .9}) scale(.8 -.8)" fill="#ffffff" d="${outline.path}"/></svg>\n`;
    await output(`packages/brand/assets/${service.faviconFile}`, svg, write);
  }
  const assets = await readdir(resolve(root, "packages/brand/assets"));
  if (assets.sort().join() !== SERVICE_CATALOG.map((item) => item.faviconFile).sort().join()) throw new Error("Unexpected or missing brand asset");
  const lock = { schemaVersion: 1, packages: {} };
  for (const name of names) {
    const dir = resolve(root, `packages/${name}`);
    const pkg = await readJson(`packages/${name}/package.json`);
    if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error(`Release version must be exact SemVer: ${pkg.name}`);
    const files = {};
    for (const file of await walk(dir)) {
      const path = relative(dir, file).replaceAll("\\", "/");
      if (path === "manifest.json" || path.startsWith("dist/") || path.startsWith("test/")) continue;
      files[path] = hash(await readFile(file));
    }
    const manifest = { schemaVersion: 1, name: pkg.name, version: pkg.version, sourceIntegrity: hash(json(files)), files };
    if (name === "brand") manifest.services = SERVICE_CATALOG;
    await output(`packages/${name}/manifest.json`, json(manifest), write);
    lock.packages[pkg.name] = { version: pkg.version, sourceIntegrity: manifest.sourceIntegrity };
  }
  const npmLock = await readJson("package-lock.json");
  for (const name of names) {
    const pkgName = `@service-arito/${name}`;
    const version = lock.packages[pkgName].version;
    if (npmLock.packages[`packages/${name}`]?.version !== version) throw new Error(`Update npm lock workspace package version: ${pkgName}`);
    for (const appDir of appDirs) {
      if (name === "ui" && appDir === "clip") continue;
      const appPkg = await readJson(`apps/${appDir}/package.json`);
      const lockEntry = npmLock.packages[`apps/${appDir}`];
      if (appPkg.dependencies?.[pkgName] !== version || lockEntry?.dependencies?.[pkgName] !== version) {
        throw new Error(`Update explicit workspace consumer dependency and npm lock: apps/${appDir} -> ${pkgName}@${version}`);
      }
    }
  }
  const ui = await readJson("packages/ui/package.json");
  if (ui.dependencies["@service-arito/brand"] !== lock.packages["@service-arito/brand"].version) throw new Error("UI must pin the exact brand version");
  await output("shared-ui.lock.json", json(lock), write);
  return lock;
}
function newer(next, old) {
  const a = next.split(".").map(Number), b = old.split(".").map(Number);
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; }
  return false;
}
async function pack() {
  await expectedManifests();
  const outputDir = resolve(root, ".shared-ui-release");
  await rm(outputDir, { force: true, recursive: true }); await mkdir(outputDir);
  const packages = [];
  for (const name of names) {
    const args = ["pack", `--workspace=@service-arito/${name}`, "--json", "--ignore-scripts", "--pack-destination", outputDir];
    const pick = (output) => {
      const parsed = JSON.parse(output);
      return Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
    };
    const first = pick(execFileSync(npm, args, { cwd: root, encoding: "utf8", shell: process.platform === "win32" }));
    const firstBytes = await readFile(resolve(outputDir, first.filename));
    const second = pick(execFileSync(npm, args, { cwd: root, encoding: "utf8", shell: process.platform === "win32" }));
    const secondBytes = await readFile(resolve(outputDir, second.filename));
    if (!firstBytes.equals(secondBytes) || first.integrity !== second.integrity) throw new Error(`Non-reproducible package: ${name}`);
    if (!first.files.some((file) => file.path === "dist/index.js") || !first.files.some((file) => file.path === "manifest.json")) throw new Error(`Incomplete distribution: ${name}`);
    packages.push({ name: first.name, version: first.version, file: first.filename, integrity: first.integrity, sha256: hash(firstBytes) });
  }
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const manifest = { schemaVersion: 1, source: { repository: "https://github.com/ai-arito/releasekit", commit }, packages };
  await writeFile(resolve(outputDir, "manifest.json"), json(manifest));
  console.log(json(manifest));
}
try {
  if (command === "pack") await pack();
  else {
    const current = await expectedManifests(command === "write");
    if (command === "version-check") {
      const ref = process.argv[3];
      if (!ref || !/^[\w./-]+$/.test(ref) || ref.startsWith("-")) throw new Error("A valid base ref is required");
      execFileSync("git", ["rev-parse", "--verify", ref], { cwd: root, stdio: "pipe" });
      const hasLock = execFileSync("git", ["ls-tree", "--name-only", ref, "shared-ui.lock.json"], { cwd: root, encoding: "utf8" }).trim();
      if (hasLock) {
        const previous = JSON.parse(execFileSync("git", ["show", `${ref}:shared-ui.lock.json`], { cwd: root, encoding: "utf8" }));
        for (const [name, pkg] of Object.entries(current.packages)) {
          const before = previous.packages[name];
          if (before && pkg.sourceIntegrity !== before.sourceIntegrity && !newer(pkg.version, before.version)) throw new Error(`Bump ${name}; published versions are immutable`);
        }
      }
    } else if (!["check", "write"].includes(command)) throw new Error(`Unknown command: ${command}`);
    console.log(`Shared UI ${command}: OK`);
  }
} catch (error) { console.error(error); process.exitCode = 1; }
