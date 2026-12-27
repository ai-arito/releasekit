import { Hono, type Context } from "hono";
import {
  createEntry,
  deleteEntry,
  deleteOutput,
  entryInputSchema,
  getDashboardBootstrap,
  getOutput,
  issueOutputLi1Link,
  listOutputs,
  outputSettingsInputSchema,
  saveOutputSettings,
  updateEntry,
} from "@service-arito/logset-core/worker";

import { requireServiceAuth, sessionIdentity } from "../core/auth";
import { jsonData, parseJson } from "../core/http";
import { authorizeLogsetSession } from "../core/internal-sso";
import { createAccountLogsetRuntime } from "../core/logset-runtime";
import type { AppEnv } from "../types";

const logset = new Hono<AppEnv>();
logset.use("*", requireServiceAuth);


type Access = Awaited<ReturnType<typeof authorizeLogsetSession>>;
type Runtime = ReturnType<typeof createAccountLogsetRuntime>;

async function respond(c: Context<AppEnv>, run: (runtime: Runtime, access: Access) => Promise<unknown>, status: 200 | 201 = 200) {
  const access = await authorizeLogsetSession(c.env, sessionIdentity(c));
  return jsonData(c, await run(createAccountLogsetRuntime(c.env), access), status);
}

logset.get("/me", async c => jsonData(c, await authorizeLogsetSession(c.env, sessionIdentity(c))));

logset.get("/bootstrap", c => respond(c, (runtime, access) => {
  const url = new URL(c.req.url);
  const savedCircle = url.searchParams.get("savedCircle");
  const saved = savedCircle ? { circleId: savedCircle, workId: url.searchParams.get("savedWork") } : null;
  return getDashboardBootstrap(runtime, access, url.search,
    url.searchParams.get("scope") === "selected" ? { saved } : undefined);
}));

logset.get("/outputs", c => respond(c, (runtime, access) => {
  const raw = c.req.query("offset") ?? "0";
  return listOutputs(runtime, access, {
    offset: /^\d+$/.test(raw) ? Number(raw) : -1,
    circleId: c.req.query("circleId"),
    workId: c.req.query("workId"),
  });
}));

logset.get("/outputs/:outputId", c => respond(c, (runtime, access) =>
  getOutput(runtime, access, c.req.param("outputId"), Number(c.req.query("offset") ?? "0"))));

logset.post("/outputs/:outputId/li1-link", async c => {
  const access = await authorizeLogsetSession(c.env, sessionIdentity(c));
  const runtime = createAccountLogsetRuntime(c.env, access);
  return jsonData(c, await issueOutputLi1Link(runtime, access, c.req.param("outputId")), 201);
});

logset.put("/works/:workId/settings", c => respond(c, async (runtime, access) =>
  saveOutputSettings(runtime, access, {
    workId: c.req.param("workId"),
    settings: await parseJson(c, outputSettingsInputSchema),
  })));

logset.delete("/outputs/:outputId", c => respond(c, (runtime, access) =>
  deleteOutput(runtime, access, c.req.param("outputId"))));

logset.post("/outputs/:outputId/entries", c => respond(c, async (runtime, access) =>
  createEntry(runtime, access, {
    outputId: c.req.param("outputId"),
    ...await parseJson(c, entryInputSchema),
  }), 201));

logset.put("/entries/:entryId", c => respond(c, async (runtime, access) =>
  updateEntry(runtime, access, {
    entryId: c.req.param("entryId"),
    ...await parseJson(c, entryInputSchema),
  })));

logset.delete("/entries/:entryId", c => respond(c, (runtime, access) =>
  deleteEntry(runtime, access, c.req.param("entryId"))));

export default logset;
