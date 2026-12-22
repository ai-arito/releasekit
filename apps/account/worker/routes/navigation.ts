import { Hono } from "hono";
import { requireAuth } from "../core/auth";
import { jsonData, parseJson } from "../core/http";
import { intentSchema, selectSchema, intentStatus, requestIntent, selectIntent } from "../core/shared-intent";
import type { AppEnv } from "../types";

const navigation = new Hono<AppEnv>();
navigation.use("*", requireAuth);
navigation.get("/intent", c => jsonData(c, intentStatus(c.env)));
navigation.post("/intent", async c => jsonData(c, await requestIntent(c.env, c.get("user").id, await parseJson(c, intentSchema), c.get("requestId"), Boolean(c.get("user").developer_mode))));
navigation.post("/intent/:requestId/select", async c => jsonData(c, await selectIntent(c.env, c.get("user").id, c.req.param("requestId"), await parseJson(c, selectSchema), Boolean(c.get("user").developer_mode))));
export default navigation;
