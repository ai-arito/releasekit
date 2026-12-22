export type Bindings = Env;

export type AppEnv = {
  Bindings: Bindings;
  Variables: { requestId: string };
};
