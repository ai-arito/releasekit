export function isPublicUninstrumentedRequest(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const path = new URL(request.url).pathname;
  if (path === "/api/health"
    || path === "/.well-known/oauth-authorization-server"
    || path === "/.well-known/oauth-protected-resource/mcp"
    || path.startsWith("/assets/")) return true;
  return request.method === "GET" && path === "/mcp" && !request.headers.has("Authorization");
}
