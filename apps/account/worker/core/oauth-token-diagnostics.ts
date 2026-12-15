import { readBoundedJson } from "./bounded-json";

const tokenErrorCodes = new Set([
  "invalid_request", "invalid_client", "invalid_grant", "unauthorized_client",
  "unsupported_grant_type", "invalid_scope", "invalid_target", "access_denied",
  "server_error", "temporarily_unavailable",
]);
const grantTypes = new Set([
  "authorization_code", "refresh_token", "client_credentials",
  "urn:ietf:params:oauth:grant-type:token-exchange",
]);

function userAgentFamily(value: string | null): string {
  if (!value) return "missing";
  if (/codex-mcp-client\//iu.test(value)) return "codex";
  if (/chatgpt|openai-mcp/iu.test(value)) return "chatgpt";
  if (/claude/iu.test(value)) return "claude";
  if (/^curl\//iu.test(value)) return "curl";
  if (/^Mozilla\//u.test(value)) return "browser";
  return "other";
}

export async function recordOAuthTokenFailure(request: Pick<Request, "headers" | "text">, response: Response): Promise<void> {
  if (response.status < 400 || response.status >= 500) return;
  try {
    const payload = await readBoundedJson(response.clone(), 4 * 1024);
    const error = payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).error : undefined;
    const text = await request.text();
    const form = new URLSearchParams(text);
    const grant = request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() === "application/x-www-form-urlencoded"
      ? form.get("grant_type") ?? undefined : "other";
    console.info(JSON.stringify({
      event: "oauth_token_failed",
      error: typeof error === "string" && tokenErrorCodes.has(error) ? error : "other",
      grantType: typeof grant === "string" && grantTypes.has(grant) ? grant : grant === undefined ? "missing" : "other",
      userAgentFamily: userAgentFamily(request.headers.get("User-Agent")),
    }));
  } catch {
    console.warn(JSON.stringify({ event: "oauth_token_diagnostic_unavailable" }));
  }
}
