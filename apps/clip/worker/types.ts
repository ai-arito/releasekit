import type { ClipEnv } from "@service-arito/clip-core/worker";
import type { SymbolicatorContainer } from "./core/symbolicator-container";

export type { IngestQueueMessage } from "@service-arito/clip-core/worker";

type RuntimeBindings = Omit<ClipEnv, "clipIngestBridge" | "SYMBOLICATOR"> & {
  SYMBOLICATOR?: DurableObjectNamespace<SymbolicatorContainer>;
  REDIRECT_APP_TO_ACCOUNT?: string;
};

export type Bindings = Omit<Env, keyof RuntimeBindings> & RuntimeBindings;
export type AppEnv = { Bindings: Bindings };
