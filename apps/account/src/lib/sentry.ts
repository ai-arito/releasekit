import * as Sentry from "@sentry/react";
import {
  redactSensitiveText,
  redactSensitiveUrl,
  sanitizeBreadcrumbData,
  sanitizeReplaySpanData,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
  CLIP_TELEMETRY,
} from "../../shared/tracking";

export { captureException, sendFeedback, setUser } from "@sentry/react";

export function initialize() {
  Sentry.init({
    ...CLIP_TELEMETRY,
    integrations: [
      Sentry.replayIntegration({
        maskAllText: true,
        maskAllInputs: true,
        blockAllMedia: true,
        unmask: [],
        unblock: [],
        beforeAddRecordingEvent(event) {
          // DOMの媒体を遮断しても、読み込み時間の記録にはURLが残るため、媒体のresource spanも除く。
          if (event.data.tag === "performanceSpan") {
            const payload = event.data.payload;
            if (/^resource\.(?:img|image|audio|video|object|embed|input|track)$/u.test(payload.op)) return null;
            const nextDescription = typeof payload.description === "string"
              ? redactSensitiveUrl(payload.description)
              : payload.description;
            const nextData = sanitizeReplaySpanData(payload.data);
            if (nextDescription !== payload.description || nextData !== undefined) {
              return {
                ...event,
                data: {
                  ...event.data,
                  payload: {
                    ...payload,
                    description: nextDescription,
                    ...(nextData !== undefined ? { data: nextData } : {}),
                  },
                },
              };
            }
            return event;
          }
          if (event.data.tag === "breadcrumb") {
            const payload = event.data.payload;
            const nextMessage = typeof payload.message === "string"
              ? redactSensitiveText(payload.message)
              : payload.message;
            const nextData = sanitizeBreadcrumbData(payload.data);
            return {
              ...event,
              data: {
                ...event.data,
                payload: {
                  ...payload,
                  ...(nextMessage !== undefined ? { message: nextMessage } : {}),
                  ...(nextData !== undefined ? { data: nextData } : {}),
                },
              },
            };
          }
          return event;
        },
      }),
    ],
    beforeSend(event) {
      return sanitizeSentryEvent(event);
    },
    beforeBreadcrumb(breadcrumb) {
      return sanitizeSentryBreadcrumb(breadcrumb);
    },
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 1.0,
  });
  Sentry.addEventProcessor((event) => sanitizeSentryEvent(event));
}
