import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: [resolve(import.meta.dirname, "../../account/worker/core/hub-tools.ts")],
  external: ["cloudflare:workers"], bundle: true, platform: "node", format: "cjs", write: false,
});
const module = {};
new Function("module", "require", outputFiles[0].text)(module, id => {
  return id === "cloudflare:workers" ? {} : process.getBuiltinModule(id);
});
const { loadHubToolCatalog, findHubTool } = module.exports;

test("Clip catalog separates raw data, summaries and credentials", async () => {
  const { tools } = await loadHubToolCatalog({});
  for (const name of ["list_issue_events", "get_event", "get_crash_forensics", "list_feedback", "get_feedback", "export_issues_for_ai"]) {
    const key = "clip_" + name;
    const tool = await findHubTool({}, key);
    assert.equal(tool.requiredScope, "clip.raw.read", key);
    assert.deepEqual(tool.requiredPermissions, { allOf: ["clip.view", "clip.raw.view"], anyOf: [] }, key);
  }
  for (const name of ["clip_get_dsn_setup", "clip_get_plugin_bundle"]) {
    const tool = await findHubTool({}, name);
    assert.equal(tool.requiredScope, "clip.write");
    assert.deepEqual(tool.requiredPermissions, { allOf: ["clip.view", "clip.manage"], anyOf: [] });
  }
  assert.equal(tools.find(tool => tool.namespacedName === "clip_get_issue")?.requiredScope, "clip.read");
});
