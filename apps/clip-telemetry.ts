// The JS SDK requires a numeric DSN project ID and truncates UUIDs starting
// with digits. Only the tunnel URL selects the Clip project and authenticates it.
export function clipTelemetry(clipDsn: string) {
  if (!clipDsn) return { dsn: "", tunnel: "", enabled: false };
  const { origin, username, pathname } = new URL(clipDsn);
  const sdkDsn = new URL("/1", origin);
  sdkDsn.username = username;
  return {
    dsn: sdkDsn.href,
    tunnel: `${origin}/api${pathname}/envelope/?sentry_key=${username}`,
    enabled: true,
  };
}
