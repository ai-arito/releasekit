export type Bindings = Omit<Env, "ACCOUNT"> & {
  ACCOUNT_DB: D1Database;
  PUBLIC_MEDIA_ORIGIN?: string;
};

export type AppEnv = {
  Bindings: Bindings;
  Variables: { requestId: string };
};
