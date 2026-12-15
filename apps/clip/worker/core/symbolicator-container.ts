import { Container } from "@cloudflare/containers";
import type { Bindings } from "../types";

const STOP_TOKEN = "symbolicator-idle-stop";
const STOP_GRACE_MS = 30_000;

export class SymbolicatorContainer extends Container<Bindings> {
  defaultPort = 3021;
  sleepAfter = "60s";
  enableInternet = true;
  pingEndpoint = "/healthcheck";

  override async fetch(request: Request) {
    // Invalidate any pending kill before forwarding new analysis work.
    this.ctx.storage.kv.delete(STOP_TOKEN);
    return super.fetch(request);
  }

  override onStart() {
    this.ctx.storage.kv.delete(STOP_TOKEN);
  }

  override async onActivityExpired() {
    if (!this.ctx.container?.running) return;

    // The SDK excludes in-flight requests. Persist the watchdog before SIGTERM
    // so it survives a Durable Object restart or a failed signal.
    const token = crypto.randomUUID();
    this.ctx.storage.kv.put(STOP_TOKEN, token);
    const deadline = Math.ceil((Date.now() + STOP_GRACE_MS) / 1000) * 1000;
    await this.schedule(new Date(deadline), "forceStopIfStillIdle", token);
    if (this.ctx.storage.kv.get(STOP_TOKEN) !== token) return;

    console.info("Symbolicator idle for 60s, sending SIGTERM");
    await this.stop();
  }

  async forceStopIfStillIdle(token: string) {
    if (!token || this.ctx.storage.kv.get(STOP_TOKEN) !== token) return;
    this.ctx.storage.kv.delete(STOP_TOKEN);
    if (!this.ctx.container?.running) return;

    console.warn("Symbolicator still running after 30s shutdown grace, forcing stop");
    await this.destroy();
  }
}
