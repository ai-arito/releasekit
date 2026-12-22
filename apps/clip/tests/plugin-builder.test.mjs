import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [resolve(import.meta.dirname, "../../../packages/clip-core/src/plugin-builder.ts")],
  bundle: true,
  format: "esm",
  write: false,
});
const { renderRpgMakerPlugin, renderTyranoConfig } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);

const config = {
  projectId: "project",
  ingestToken: "token",
  endpoint: "https://example.com/ingest",
  dsn: "https://key@example.com/42",
  gameVersion: "1.0.0",
};

for (const suffix of ["$'test", "$`test", "$&test", "$$test"]) {
  for (const render of [renderRpgMakerPlugin, renderTyranoConfig]) {
    test(`${render.name} preserves literal ${suffix} without duplicating template text`, () => {
      for (const key of ["projectId", "endpoint", "dsn"]) {
        const value = config[key] + suffix;
        const source = render({ ...config, [key]: value, gameVersion: suffix });
        new Function(source);
        assert.ok(source.includes(JSON.stringify(value)));
        if (key === "projectId" && render === renderRpgMakerPlugin) {
          assert.ok(source.includes("* @default " + value));
        }
        assert.equal(source.replaceAll(value, config[key]), render(config));
      }
    });
  }
}
