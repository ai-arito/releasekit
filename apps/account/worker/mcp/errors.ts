import type { CallToolResult } from "@modelcontextprotocol/server";
import { ApiError, isTransientD1Error } from "../core/http";

export function mcpAccessError(error: unknown): Response {
  if (error instanceof ApiError) {
    return Response.json({ error: error.code }, { status: error.status, headers: { "Cache-Control": "no-store" } });
  }
  if (!isTransientD1Error(error)) throw error;
  console.warn(JSON.stringify({
    message: "transient d1 error",
    path: "/mcp",
    error: error instanceof Error ? error.message : String(error),
  }));
  return Response.json({ error: "DATABASE_OVERLOADED" }, {
    status: 503,
    headers: { "Cache-Control": "no-store", "Retry-After": "5" },
  });
}

export function toolError(error: unknown): CallToolResult {
  let failure;
  if (error instanceof ApiError) {
    failure = { code: error.code, message: error.message, details: error.details };
  } else if (isTransientD1Error(error)) {
    console.warn(JSON.stringify({
      message: "transient d1 error in mcp tool",
      error: error instanceof Error ? error.message : String(error),
    }));
    failure = { code: "DATABASE_OVERLOADED", message: "現在アクセスが集中しています。しばらくしてからもう一度お試しください。" };
  } else {
    console.error(JSON.stringify({
      message: "mcp tool execution failed",
      error: error instanceof Error ? error.message : String(error),
    }));
    failure = { code: "INTERNAL_ERROR", message: "処理中に問題が発生しました。" };
  }
  return { isError: true, content: [{ type: "text", text: JSON.stringify(failure) }] };
}
