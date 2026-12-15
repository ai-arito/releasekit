import type { LogsetRuntime } from "@service-arito/logset-core/worker";
import type { Bindings } from "../types";
import { issueLi1Link } from "./account";
import { flushCachePurgesInBackground } from "./public-cache";
import { limitOperation } from "./rate-limit";
import { currentAccountWorkLanguages } from "./work-languages";

export function createLogsetRuntime(env: Bindings): LogsetRuntime {
  return {
    db: env.DB,
    publicOrigin: env.APP_ORIGIN,
    limitOperation: (key) => limitOperation(env, key),
    flushPublicCachePurges: () => flushCachePurgesInBackground(env),
    currentAccountWorkLanguages: (scope, deadline) => currentAccountWorkLanguages(env, scope, deadline),
    issueLi1Link: (input) => issueLi1Link(env, input),
  };
}
