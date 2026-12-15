import * as Sentry from "@sentry/cloudflare";
import { sanitizeSentryBreadcrumb, sanitizeSentryEvent, CLIP_TELEMETRY, TRACKING_ENABLED } from "../shared/tracking";
import { runScheduledCleanup } from "./core/scheduled-cleanup";
import { handleIngestQueueBatch } from "./core/sentry-store";
import type { Bindings, IngestQueueMessage } from "./types";
import { domainBrowser, domainHealth } from "./routes/browser";

export { AccountHubInternalApi } from "./internal/account-hub";
export { ClipIngestInternalApi } from "./internal/clip-ingest";
export { SymbolicatorContainer } from "./core/symbolicator-container";

const handler = {
  fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
    return domainBrowser.fetch(request, env, ctx);
  },
  queue(batch: MessageBatch<IngestQueueMessage>, env: Bindings, ctx: ExecutionContext) {
    return handleIngestQueueBatch(batch, env, ctx);
  },
  scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduledCleanup(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Bindings, IngestQueueMessage>;

const instrumentedHandler = Sentry.withSentry(
  () => ({
    ...CLIP_TELEMETRY,
    environment: "worker",
    enabled: TRACKING_ENABLED,
    tracesSampleRate: 0,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      mcp: { inputs: false, outputs: false },
    },
    beforeSend(event) {
      return sanitizeSentryEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return sanitizeSentryBreadcrumb(breadcrumb);
    },
  }),
  handler,
);

const ownEnvelopePath = CLIP_TELEMETRY.tunnel && new URL(CLIP_TELEMETRY.tunnel).pathname;

export default {
  ...instrumentedHandler,
  fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
    if ((request.method === "GET" || request.method === "HEAD") && new URL(request.url).pathname === "/api/v3/health") {
      return domainHealth.fetch(request, env, ctx);
    }
    // Avoid reporting ingestion failures back to the same endpoint.
    if (new URL(request.url).pathname === ownEnvelopePath) return handler.fetch(request, env, ctx);
    return instrumentedHandler.fetch(request, env, ctx);
  },
  queue(batch: MessageBatch<IngestQueueMessage>, env: Bindings, ctx: ExecutionContext) {
    return handleIngestQueueBatch(batch, env, ctx);
  },
  scheduled(controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduledCleanup(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Bindings, IngestQueueMessage>;
