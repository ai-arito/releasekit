import { clipTelemetry } from "../../clip-telemetry";

export const TRACKING_ENABLED = false;

export const GA_MEASUREMENT_ID = "";
const CLIP_DSN = "";
export const CLIP_TELEMETRY = clipTelemetry(CLIP_DSN);
export * from "../../shared-tracking";
