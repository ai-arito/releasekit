const channelName = "logset:auth";
export const REAUTH_WINDOW = "logset-reauth";

export function loginHref(next: string): string {
  return `/api/v1/auth/start?next=${encodeURIComponent(next)}`;
}

export const reauthHref = loginHref("/auth/complete");

export function announceSignedIn(): void {
  const channel = new BroadcastChannel(channelName);
  channel.postMessage("signed-in");
  channel.close();
}

export function onSignedIn(listener: () => void): () => void {
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = (event) => { if (event.data === "signed-in") listener(); };
  return () => channel.close();
}
