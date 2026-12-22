import { BannerApiError } from "@service-arito/banner-core/worker";
import { ClipApiError } from "@service-arito/clip-core/worker";
import { Li1ApiError } from "@service-arito/li1-core/worker";
import { LogsetApiError } from "@service-arito/logset-core/worker";
import { toAccountClipStatus } from "./clip-runtime";
import { ApiError } from "./http";

export function serviceError(error: unknown): ApiError | undefined {
  if (error instanceof LogsetApiError || error instanceof BannerApiError) {
    return new ApiError(error.status, error.code, error.message, error.details);
  }
  if (error instanceof Li1ApiError) {
    const headers = error.retryAfter ? { "Retry-After": error.retryAfter } : undefined;
    return new ApiError(error.status, error.code, error.message, error.details, headers);
  }
  if (error instanceof ClipApiError) {
    const details = error.details && typeof error.details === "object" && !Array.isArray(error.details)
      ? (error.details as Record<string, unknown>)
      : undefined;
    return new ApiError(toAccountClipStatus(error.status), error.code, error.message, details);
  }
}
