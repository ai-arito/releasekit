import { Hono } from "hono";
import type { AppEnv } from "../types";
import { authorizationForSession, requireAuth } from "../core/auth";
import {
  createEntry,
  deleteEntry,
  deleteOutput,
  getDashboardBootstrap,
  getOutput,
  issueOutputLi1Link,
  listOutputs,
  saveOutputSettings,
  updateEntry,
} from "../core/changelogs";
import { entryInputSchema, outputSettingsInputSchema } from "../core/changelog-schema";
import { jsonData, parseJson } from "../core/http";

const changelogs = new Hono<AppEnv>();
changelogs.use("*", requireAuth);

changelogs.get("/me", async (c) => jsonData(c, await authorizationForSession(c)));

changelogs.get("/bootstrap", async (c) => {
  const authorization = await authorizationForSession(c);
  return jsonData(c, await getDashboardBootstrap(c.env, authorization, new URL(c.req.url).search));
});

changelogs.get("/outputs", async (c) => {
  return jsonData(c, await listOutputs(c.env, await authorizationForSession(c)));
});

changelogs.get("/outputs/:outputId", async (c) => {
  return jsonData(c, await getOutput(c.env, await authorizationForSession(c), c.req.param("outputId"), Number(c.req.query("offset") ?? "0")));
});

changelogs.post("/outputs/:outputId/li1-link", async (c) => {
  return jsonData(
    c,
    await issueOutputLi1Link(c.env, await authorizationForSession(c), c.req.param("outputId")),
    201,
  );
});

changelogs.put("/works/:workId/settings", async (c) => {
  const settings = await parseJson(c, outputSettingsInputSchema);
  return jsonData(c, await saveOutputSettings(c.env, await authorizationForSession(c), {
    workId: c.req.param("workId"),
    settings,
  }));
});

changelogs.delete("/outputs/:outputId", async (c) => {
  return jsonData(c, await deleteOutput(
    c.env,
    await authorizationForSession(c),
    c.req.param("outputId"),
  ));
});

changelogs.post("/outputs/:outputId/entries", async (c) => {
  const input = await parseJson(c, entryInputSchema);
  return jsonData(c, await createEntry(c.env, await authorizationForSession(c), {
    outputId: c.req.param("outputId"),
    ...input,
  }), 201);
});

changelogs.put("/entries/:entryId", async (c) => {
  const input = await parseJson(c, entryInputSchema);
  return jsonData(c, await updateEntry(c.env, await authorizationForSession(c), {
    entryId: c.req.param("entryId"),
    ...input,
  }));
});

changelogs.delete("/entries/:entryId", async (c) => {
  return jsonData(c, await deleteEntry(
    c.env,
    await authorizationForSession(c),
    c.req.param("entryId"),
  ));
});

export default changelogs;
