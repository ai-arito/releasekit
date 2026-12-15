import { createApp } from "./app-base";
import authRoutes from "./routes/auth";
import changelogRoutes from "./routes/changelogs";
import sharedRoutes from "./routes/shared";
import { ContractError, publicContractError } from "./core/contract-http";
import { errorResponse } from "./core/http";

const app = createApp();
app.route("/api/v1/auth", authRoutes);
app.route("/api/v1/shared", sharedRoutes);
app.route("/api/v1", changelogRoutes);

app.onError((error, c) => {
  if (c.req.path.startsWith("/api/v1/shared/")) {
    const publicError = publicContractError(error);
    if (publicError instanceof ContractError && publicError.retryAfter) c.header("Retry-After", publicError.retryAfter);
    c.header("Cache-Control", "private, no-store");
    c.header("Cloudflare-CDN-Cache-Control", "no-store");
    return c.json({ error: { code: publicError.code, message: publicError.message, ...(publicError.details ? { details: publicError.details } : {}) } }, publicError.status);
  }
  return errorResponse(c, error);
});

export default app;
