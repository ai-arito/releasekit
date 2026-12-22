import { clipTelemetry } from "../../clip-telemetry";

export const GA_MEASUREMENT_ID = "";
export const CLIP_DSN = "";
export const CLIP_TELEMETRY = clipTelemetry(CLIP_DSN);
export const TRACKING_ORIGIN: string = "";
export * from "../../shared-tracking";
