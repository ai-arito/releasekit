import { Hono } from "hono";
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
import { requireAuth } from "../core/auth";
import { jsonData, parseJson } from "../core/http";
import { authorizeLogsetSession } from "../core/internal-sso";
import { createAccountLogsetRuntime } from "../core/logset-runtime";
import type { AppEnv } from "../types";

const logset = new Hono<AppEnv>();
logset.use("*", requireAuth);

function sessionIdentity(c: import("hono").Context<AppEnv>) {
  return {
    userId: c.get("user").id,
    accountSessionId: c.get("session").id,
  };
}

logset.get("/me", async (c) => {
  return jsonData(c, await authorizeLogsetSession(c.env, sessionIdentity(c)));
});

logset.get("/bootstrap", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  const url = new URL(c.req.url);
  const savedCircle = url.searchParams.get("savedCircle");
  const saved = savedCircle ? { circleId: savedCircle, workId: url.searchParams.get("savedWork") } : null;
  return jsonData(
    c,
    await getDashboardBootstrap(
      createAccountLogsetRuntime(c.env),
      authorization,
      url.search,
      url.searchParams.get("scope") === "selected" ? { saved } : undefined,
    ),
  );
});

logset.get("/outputs", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  return jsonData(c, await listOutputs(createAccountLogsetRuntime(c.env), authorization));
});

logset.get("/outputs/:outputId", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  return jsonData(
    c,
    await getOutput(
      createAccountLogsetRuntime(c.env),
      authorization,
      c.req.param("outputId"),
      Number(c.req.query("offset") ?? "0"),
    ),
  );
});

logset.post("/outputs/:outputId/li1-link", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  return jsonData(
    c,
    await issueOutputLi1Link(createAccountLogsetRuntime(c.env), authorization, c.req.param("outputId")),
    201,
  );
});

logset.put("/works/:workId/settings", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  const settings = await parseJson(c, outputSettingsInputSchema);
  return jsonData(
    c,
    await saveOutputSettings(createAccountLogsetRuntime(c.env), authorization, {
      workId: c.req.param("workId"),
      settings,
    }),
  );
});

logset.delete("/outputs/:outputId", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  return jsonData(
    c,
    await deleteOutput(createAccountLogsetRuntime(c.env), authorization, c.req.param("outputId")),
  );
});

logset.post("/outputs/:outputId/entries", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  const input = await parseJson(c, entryInputSchema);
  return jsonData(
    c,
    await createEntry(createAccountLogsetRuntime(c.env), authorization, {
      outputId: c.req.param("outputId"),
      ...input,
    }),
    201,
  );
});

logset.put("/entries/:entryId", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  const input = await parseJson(c, entryInputSchema);
  return jsonData(
    c,
    await updateEntry(createAccountLogsetRuntime(c.env), authorization, {
      entryId: c.req.param("entryId"),
      ...input,
    }),
  );
});

logset.delete("/entries/:entryId", async (c) => {
  const authorization = await authorizeLogsetSession(c.env, sessionIdentity(c));
  return jsonData(
    c,
    await deleteEntry(createAccountLogsetRuntime(c.env), authorization, c.req.param("entryId")),
  );
});

export default logset;
