import { CROSS_SERVICE_LIMITS, CROSS_SERVICE_PATHS } from "@service-arito/brand/contracts";
import { ApiError, readBoundedJson, readClipWorkSummary, searchClipNavigation } from "@service-arito/clip-core/worker";
import { serviceSearchRequestSchema, serviceSummaryRequestSchema } from "../../shared/unified-ui-api";
import type { Bindings } from "../types";

const headers = {
  "Cache-Control": "private, no-store",
  "Cloudflare-CDN-Cache-Control": "no-store",
};

export async function handleUnifiedRead(env: Bindings, request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: { code: "NOT_FOUND", message: "操作が見つかりません。" } }, { status: 404, headers });
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (env.SERVICE_EMERGENCY_STOP === "true") {
      throw new ApiError(503, "SERVICE_UNAVAILABLE", "サービスを停止しています。");
    }
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ApiError(503, "SERVICE_UNAVAILABLE", "取得できませんでした。"));
      }, CROSS_SERVICE_LIMITS.timeoutMs);
    });
    const path = new URL(request.url).pathname;
    const raw = await readBoundedJson(request, CROSS_SERVICE_LIMITS.internalReadBytes, controller.signal);
    const result = await Promise.race([
      timeout,
      path === CROSS_SERVICE_PATHS.serviceInternal.summary
        ? (() => {
            const parsed = serviceSummaryRequestSchema.safeParse(raw);
            if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
            return readClipWorkSummary(env.DB, parsed.data.authorization, parsed.data.targets, controller.signal);
          })()
        : (() => {
            const parsed = serviceSearchRequestSchema.safeParse(raw);
            if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
            return searchClipNavigation(env.DB, parsed.data.authorization, parsed.data, controller.signal);
          })(),
    ]);
    const response = JSON.stringify({ data: result });
    if (new TextEncoder().encode(response).byteLength > CROSS_SERVICE_LIMITS.responseBytes) {
      throw new ApiError(503, "INVALID_SERVICE_RESPONSE", "応答が大きすぎます。");
    }
    return new Response(response, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  } catch (error) {
    const status = error instanceof ApiError ? (error.status === 413 ? 422 : error.status) : 503;
    const code = status === 422 ? "VALIDATION_ERROR" : status === 403 ? "FORBIDDEN" : status === 404 ? "NOT_FOUND" : "SERVICE_UNAVAILABLE";
    return Response.json(
      { error: { code, message: status === 422 ? "入力内容を確認してください。" : "取得できませんでした。" } },
      { status, headers },
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}
