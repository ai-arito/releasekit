import { Hono } from "hono";
import { resolveSession } from "../core/auth";
import { ApiError, jsonData, parseJson } from "../core/http";
import { readContext, saveContext, saveContextSchema, workSummary, summarySchema, navigationSearch, searchSchema } from "../core/shared-account";
import type { AppEnv } from "../types";

const routes = new Hono<AppEnv>();
for (const path of ["/account/work-context", "/account/work-summary", "/navigation/search"]) routes.use(path, async (c, next) => {
  const auth = await resolveSession(c);
  if (!auth) throw new ApiError(401, "UNAUTHORIZED", "ログインしてください。");
  c.set("user", auth.user); c.set("session", auth.session);
  await next();
});
routes.get("/account/work-context", async c => jsonData(c, await readContext(c.env.DB, c.get("user").id)));
routes.put("/account/work-context", async c => jsonData(c, await saveContext(c.env.DB, c.get("user").id, await parseJson(c, saveContextSchema))));
routes.post("/account/work-summary", async c => jsonData(c, await workSummary(c.env, c.get("user").id, await parseJson(c, summarySchema))));
routes.post("/navigation/search", async c => jsonData(c, await navigationSearch(c.env, c.get("user").id, await parseJson(c, searchSchema))));
export default routes;
