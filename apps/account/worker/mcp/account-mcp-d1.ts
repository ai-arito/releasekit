import {
  CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY, SERVER_INFO_META_KEY, LOG_LEVEL_META_KEY,
  Server, ProtocolError, isInitializeRequest, isJSONRPCRequest, isJSONRPCResponse,
  isCallToolResult, isJsonContentType,
  parseJSONRPCMessage, type JSONRPCMessage, type JSONRPCRequest,
  type McpHandlerRequestOptions, type Transport,
} from "@modelcontextprotocol/server";
import { requireActiveUser } from "../core/auth";
import { ApiError } from "../core/http";
import type { Bindings } from "../types";
import type { AccountMcpGrantProps } from "./account-mcp";
import { ACCOUNT_TOOL_CATALOG } from "../../shared/account-tools";
import {
  McpSessionStore, mcpHash, mcpRequestKey, type McpSession, type McpOperation, type McpEvent,
} from "./account-mcp-store";

type ServerFactory = (projector?: Server) => Server;
const encoder = new TextEncoder();
const modernVersion = "2026-07-28";
const terminalStates = new Set(["complete", "unknown", "expired", "cancelled"]);
const generatedCredentialTools = new Set([
  "create_circle_integration", "rotate_circle_integration_secret", "create_circle_invitation", "create_circle_invitations",
  "clip_get_plugin_bundle", "clip_rotate_ingest_token",
]);
type InitialRunner = (deliver: (memberId: string, message: JSONRPCMessage) => Promise<void>) => Promise<void>;
type LiveExecutor = (op: McpOperation, reader: string) => Promise<JSONRPCMessage | undefined>;
function failure(code: string, status = 400): Response {
  return Response.json({ error: code }, { status, headers: { "Cache-Control": "no-store" } });
}
function empty(): Response { return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } }); }
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
async function owner(props: AccountMcpGrantProps): Promise<string> {
  return mcpHash(JSON.stringify([props.userId, props.clientId, [...new Set(props.scopes)].sort(), [...new Set(props.circleIds)].sort()]));
}

async function legacyProjector(protocol: string, initialization: unknown, existingServer?: Server): Promise<{
  server: Server; initialized: JSONRPCMessage; dispatch: (request: JSONRPCRequest) => Promise<JSONRPCMessage>;
  encode: (request: JSONRPCRequest, response: JSONRPCMessage) => Promise<JSONRPCMessage>;
}> {
  const server = existingServer ?? new Server({ name: "account.arito", version: "3.0.0" }, { capabilities: { tools: {} } });
  const pending = new Map<string, (message: JSONRPCMessage) => void>();
  const transport: Transport = {
    async start() {}, async close() {},
    async send(message) {
      if (isJSONRPCResponse(message)) pending.get(JSON.stringify(message.id))?.(message);
    },
  };
  await server.connect(transport);
  async function dispatch(message: JSONRPCRequest): Promise<JSONRPCMessage> {
    return new Promise((resolve, reject) => {
      const key = JSON.stringify(message.id);
      const timer = setTimeout(() => { pending.delete(key); reject(new Error("MCP_PUBLIC_PROJECTOR_TIMEOUT")); }, 10000);
      pending.set(key, value => { clearTimeout(timer); pending.delete(key); resolve(value); });
      transport.onmessage?.(message);
    });
  }
  const initialized = await dispatch({
    jsonrpc: "2.0", id: "mcp-internal-initialize", method: "initialize",
    params: { ...(object(initialization) ? initialization : {}), protocolVersion: protocol },
  });
  transport.onmessage?.({ jsonrpc: "2.0", method: "notifications/initialized" });
  return {
    server, initialized, dispatch,
    async encode(request, response) {
      if (!isJSONRPCResponse(response)) throw new Error("MCP_INTERNAL_INVALID_RESPONSE");
      server.setRequestHandler("tools/call", async () => {
        if ("error" in response) throw new ProtocolError(response.error.code, response.error.message, response.error.data);
        if (!isCallToolResult(response.result)) throw new Error("MCP_INTERNAL_INVALID_TOOL_RESULT");
        const result = { ...response.result };
        delete result.resultType;
        if (object(result._meta)) {
          const meta = { ...result._meta }; delete meta[SERVER_INFO_META_KEY];
          if (Object.keys(meta).length) result._meta = meta; else delete result._meta;
        }
        return result;
      });
      return dispatch(request);
    },
  };
}

async function invokeModern(request: Request, session: McpSession, initialization: unknown,
  message: JSONRPCRequest, params: Record<string, unknown>, options: McpHandlerRequestOptions | undefined,
  factory: ServerFactory, responses?: Record<string, unknown>, canInvoke?: () => Promise<boolean>): Promise<{
    response: JSONRPCMessage; projector: Awaited<ReturnType<typeof legacyProjector>>;
  }> {
  const projector = await legacyProjector(session.protocol_version, initialization);
  const { createMcpHandler } = await import("@modelcontextprotocol/server");
  const modern = createMcpHandler(() => factory(projector.server), { legacy: "reject", responseMode: "auto" });
  const init = object(initialization) ? initialization : {};
  const meta = object(params._meta) ? { ...params._meta } : {};
  for (const key of [PROTOCOL_VERSION_META_KEY, CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, LOG_LEVEL_META_KEY]) delete meta[key];
  const internalParams = {
    ...params, ...(responses ? { inputResponses: responses } : {}),
    _meta: { ...meta, [PROTOCOL_VERSION_META_KEY]: modernVersion,
      [CLIENT_CAPABILITIES_META_KEY]: init.capabilities ?? {},
      ...(init.clientInfo ? { [CLIENT_INFO_META_KEY]: init.clientInfo } : {}) },
  };
  const internalMessage = { ...message, params: internalParams };
  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": modernVersion, "Mcp-Method": message.method });
  if (typeof params.name === "string") headers.set("Mcp-Name", params.name);
  const internal = new Request(request.url, { method: "POST", headers,
    body: JSON.stringify(internalMessage), signal: request.signal });
  try {
    if (canInvoke && !await canInvoke()) throw new Error("MCP_OPERATION_CANCELLED");
    const response = await modern.fetch(internal, { ...options, parsedBody: internalMessage });
    const decoded = parseJSONRPCMessage(await response.json());
    if (!isJSONRPCResponse(decoded)) throw new Error("MCP_INTERNAL_INVALID_RESPONSE");
    if ("result" in decoded && decoded.result.resultType !== "input_required" && decoded.result.resultType !== "complete") {
      throw new Error("MCP_INTERNAL_INVALID_DISCRIMINATOR");
    }
    return { response: decoded, projector };
  } catch (error) { await projector.server.close(); throw error; }
}

async function execute(store: McpSessionStore, request: Request, session: McpSession, op: McpOperation,
  message: JSONRPCRequest, params: Record<string, unknown>, initialization: unknown, factory: ServerFactory,
  options?: McpHandlerRequestOptions, responses?: Record<string, unknown>, batch = false,
  approvedReader?: string): Promise<JSONRPCMessage | undefined> {
  const nonce = await store.claim(op, approvedReader ? "approved" : responses === undefined, approvedReader);
  if (!nonce) return;
  let projector: Awaited<ReturnType<typeof legacyProjector>> | undefined;
  try {
    const invoked = await invokeModern(request, session, initialization, message, params, options, factory, responses,
      async () => Boolean(await store.prepare(
        `SELECT 1 FROM mcp_operations o JOIN mcp_sessions s ON s.id=o.session_id WHERE o.id=?
         AND o.claim_nonce=? AND o.state='executing' AND o.cancel_requested=0 AND s.active=1
         AND s.expires_at>? AND s.absolute_expires_at>?
         AND (? IS NULL OR (o.approved_reader_nonce=? AND EXISTS(SELECT 1 FROM mcp_streams st
           WHERE st.id=o.stream_id AND st.reader_nonce=? AND st.reader_until>?)))`,
        op.id, nonce, Date.now(), Date.now(), approvedReader ?? null, approvedReader ?? null, approvedReader ?? null, Date.now(),
      ).first()));
    projector = invoked.projector;
    const response = invoked.response;
    if (isJSONRPCResponse(response) && "result" in response && response.result.resultType === "input_required") {
      const inputRequests = response.result.inputRequests;
      if (!object(inputRequests) || Object.keys(inputRequests).length !== 1 || op.round >= 8) throw new Error("MCP_INPUT_ROUNDS_UNSUPPORTED");
      const entry = Object.entries(inputRequests)[0];
      if (!entry) throw new Error("MCP_INPUT_EMPTY");
      const [key, input] = entry;
      if (!object(input) || input.method !== "elicitation/create" || !object(input.params)) throw new Error("MCP_INPUT_KIND_UNSUPPORTED");
      const serverId = `mcp-input/${op.id}/${op.round + 1}`;
      const prompt = { jsonrpc: "2.0", id: serverId, method: "elicitation/create", params: input.params };
      try {
        await store.append(op, nonce, prompt, "awaiting", { key, request: input, serverId, paramsText: JSON.stringify(params) });
      } catch (error) {
        if (op.round === 0 && error instanceof Error && error.message.includes("MCP_RETAINED_STORAGE_FULL")) {
          await store.capacityRejected(op, nonce);
        } else throw error;
      }
    } else {
      const final = await projector.encode(message, response);
      if ((responses === undefined && op.round === 0) || approvedReader) {
        if (batch || approvedReader) {
          if (await store.notRetained(op, nonce)) return final;
          return;
        }
        const completed = await store.prepare(
          "UPDATE mcp_operations SET state='complete',reserved_bytes=0 WHERE id=? AND claim_nonce=? AND state='executing' RETURNING id",
          op.id, nonce,
        ).all();
        if (completed.results.length === 1) return final;
      } else await store.append(op, nonce, final, "complete");
    }
  } catch {
    try { await store.unknown(op, nonce); } catch { }
  } finally { await projector?.server.close(); }
}

async function stream(store: McpSessionStore, op: McpOperation, after = 0,
  liveResults = new Map<string, JSONRPCMessage>(), liveExecutor?: LiveExecutor, initialRunner?: InitialRunner): Promise<Response> {
  const currentOperations = await store.prepare("SELECT * FROM mcp_operations WHERE stream_id=?", op.stream_id).all<McpOperation>();
  for (const member of currentOperations.results) await store.materializeExpired(member);
  const reader = crypto.randomUUID(), leaseMs = 5000;
  const admission = await store.prepare(
    `UPDATE mcp_streams SET reader_nonce=?,reader_until=? WHERE id=? AND reader_until<=?
     AND EXISTS(SELECT 1 FROM mcp_sessions s WHERE s.id=session_id AND s.active=1 AND s.expires_at>?) RETURNING id`,
    reader, Date.now() + leaseMs, op.stream_id, Date.now(), Date.now(),
  ).all();
  if (!admission.results.length) return failure("MCP_STREAM_ALREADY_ATTACHED", 409);
  if (!liveExecutor) {
    for (const member of currentOperations.results) {
      if (member.approved_reader_nonce && member.state === "executing" && member.claim_nonce) await store.unknown(member, member.claim_nonce);
      else if (member.generated_result && member.state === "awaiting") {
        const nonce = await store.claim(member, false);
        if (nonce) await store.append(member, nonce, { jsonrpc: "2.0", id: JSON.parse(member.request_id), error: {
          code: -32603, message: "確認用の接続が失われました。自動で再実行せず、対象の状態を確認してください。",
          data: { code: "MCP_CONFIRMATION_STREAM_LOST", automaticRetry: false, executionStarted: false },
        } }, "complete");
      }
    }
  }
  let closed = false;
  const release = async () => {
    closed = true;
    await store.prepare("UPDATE mcp_streams SET reader_until=0,reader_nonce=NULL WHERE id=? AND reader_nonce=?", op.stream_id, reader).run();
  };
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let sequence = after;
      const delivered = new Set<string>();
      const deliverLive = async (memberId: string, message: JSONRPCMessage): Promise<void> => {
        const attached = await store.prepare(
          `SELECT 1 FROM mcp_streams st JOIN mcp_sessions s ON s.id=st.session_id
           JOIN mcp_operations o ON o.stream_id=st.id WHERE st.id=? AND o.id=? AND st.reader_nonce=?
           AND st.reader_until>? AND o.cancel_requested=0 AND s.active=1 AND s.expires_at>? AND s.absolute_expires_at>?`,
          op.stream_id, memberId, reader, Date.now(), Date.now(), Date.now(),
        ).first();
        if (!attached || closed) return;
        controller.enqueue(encoder.encode(`retry: ${leaseMs + 1000}\nevent: message\ndata: ${JSON.stringify(message)}\n\n`));
        delivered.add(memberId);
      };
      let initialDone = !initialRunner;
      let initialError: unknown;
      const initialTask = initialRunner?.(deliverLive).catch(error => { initialError = error; })
        .finally(() => { initialDone = true; });
      try {
        for (const [memberId, message] of liveResults) await deliverLive(memberId, message);
        while (!closed) {
          if (initialError) throw initialError;
          const now = Date.now(), leaseUntil = now + leaseMs;
          const poll = await store.prepare(
            `UPDATE mcp_streams SET reader_until=? WHERE id=? AND reader_nonce=? AND reader_until>?
             AND EXISTS(SELECT 1 FROM mcp_sessions s WHERE s.id=session_id AND s.active=1 AND s.expires_at>?)
             RETURNING
             (SELECT json_group_array(id) FROM mcp_operations o WHERE o.stream_id=mcp_streams.id AND o.state='approved') AS approved,
             (SELECT COUNT(*) FROM mcp_operations o WHERE o.stream_id=mcp_streams.id
              AND o.state NOT IN('complete','unknown','expired','cancelled')) AS pending,
             (SELECT MIN(deadline) FROM mcp_operations o WHERE o.stream_id=mcp_streams.id
              AND o.state NOT IN('complete','unknown','expired','cancelled')) AS deadline,
             (SELECT json_group_array(json_object('id',e.id,'operation_id',e.operation_id,'sequence',e.sequence,
                'resource',e.resource,'payload_hash',e.payload_hash,'payload_parts',e.payload_parts,
                'payload_bytes',e.payload_bytes,'terminal',e.terminal)) FROM mcp_events e
                JOIN mcp_operations o ON o.id=e.operation_id
               WHERE o.stream_id=mcp_streams.id AND o.cancel_requested=0 AND e.sequence>?) AS events`,
            leaseUntil, op.stream_id, reader, now, now, sequence,
          ).first<{ pending: number; deadline: number | null; events: string; approved: string }>();
          if (!poll || closed || Date.now() >= leaseUntil) break;
          for (const id of JSON.parse(poll.approved) as string[]) {
            const member = await store.operation(id);
            if (!member || member.state !== "approved") continue;
            if (member.approved_reader_nonce !== reader || !liveExecutor) await store.abandonApproved(member);
            else {
              const final = await liveExecutor(member, reader);
              if (final) await deliverLive(member.id, final);
            }
          }
          if (poll.deadline !== null && poll.deadline <= Date.now()) {
            const expired = await store.prepare("SELECT * FROM mcp_operations WHERE stream_id=? AND deadline<=?", op.stream_id, Date.now()).all<McpOperation>();
            for (const member of expired.results) await store.materializeExpired(member);
            continue;
          }
          const events = (JSON.parse(poll.events) as McpEvent[]).sort((a, b) => a.sequence - b.sequence);
          for (const event of events) {
            if (delivered.has(event.operation_id)) { sequence = event.sequence; continue; }
            const text = await store.readPayload(op.session_id, event.resource, event.payload_hash, event.payload_parts);
            if (initialRunner && event.terminal) {
              const metadata: unknown = JSON.parse(text);
              if (object(metadata) && object(metadata.error) && object(metadata.error.data)
                && metadata.error.data.code === "MCP_OPERATION_RESULT_NOT_RETAINED") {
                sequence = event.sequence; continue;
              }
            }
            if (closed || Date.now() >= leaseUntil) break;
            const attached = await store.prepare(
              `SELECT o.cancel_requested FROM mcp_streams st JOIN mcp_sessions s ON s.id=st.session_id
               JOIN mcp_operations o ON o.stream_id=st.id WHERE st.id=? AND o.id=?
               AND st.reader_nonce=? AND st.reader_until>? AND s.active=1 AND s.expires_at>? AND s.absolute_expires_at>?`,
              op.stream_id, event.operation_id, reader, Date.now(), Date.now(), Date.now(),
            ).first<{ cancel_requested: number }>();
            if (!attached || closed || Date.now() >= leaseUntil) { closed = true; break; }
            sequence = event.sequence;
            if (attached.cancel_requested) continue;
            controller.enqueue(encoder.encode(`retry: ${leaseMs + 1000}\nid: ${event.id}\nevent: message\ndata: ${text}\n\n`));
          }
          if (closed || (!poll.pending && initialDone)) break;
          if (initialTask && !initialDone) await Promise.race([initialTask, new Promise(resolve => setTimeout(resolve, 1000))]);
          else await new Promise(resolve => setTimeout(resolve, 1000));
        }
        await initialTask;
        controller.close();
      } catch { if (!closed) controller.error(new Error("MCP_STREAM_UNAVAILABLE")); }
      finally { try { await release(); } catch { } }
    },
    cancel() { return release(); },
  });
  return new Response(body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "Mcp-Session-Id": op.session_id } });
}

export function d1LegacyMcpHandler(env: Bindings, props: AccountMcpGrantProps, factory: ServerFactory,
  validConfirmation: (value: unknown) => boolean): (request: Request, options?: McpHandlerRequestOptions) => Promise<Response> {
  return async (request, options) => {
    const store = new McpSessionStore(env.DB);
    try {
      await requireActiveUser(env.DB, props.userId);
      const origin = request.headers.get("Origin");
      if (origin && origin !== env.APP_ORIGIN) return failure("MCP_ORIGIN_REJECTED", 403);
      const sessionId = request.headers.get("Mcp-Session-Id");
      let body = options?.parsedBody;
      if (request.method === "POST") {
        if (!isJsonContentType(request.headers.get("Content-Type"))) return failure("MCP_CONTENT_TYPE_REQUIRED", 415);
        const accept = request.headers.get("Accept") ?? "";
        if (!accept.includes("application/json") || !accept.includes("text/event-stream")) return failure("MCP_ACCEPT_REQUIRED", 406);
        if (body === undefined) {
          try { body = await request.json(); }
          catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: Invalid JSON" } }, { status: 400 }); }
        }
      }
      let messages: JSONRPCMessage[];
      try { messages = request.method === "POST" ? (Array.isArray(body) ? body : [body]).map(parseJSONRPCMessage) : []; }
      catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: Invalid JSON-RPC message" } }, { status: 400 }); }
      if (messages.some(message => isJSONRPCRequest(message) && message.params
        && (Object.hasOwn(message.params, "inputResponses") || Object.hasOwn(message.params, "requestState")))) {
        return failure("MCP_LEGACY_RETRY_CHANNEL_UNSUPPORTED");
      }
      if (!sessionId) {
        const initialMessage = messages[0];
        if (messages.length !== 1 || !initialMessage || !isJSONRPCRequest(initialMessage) || !isInitializeRequest(initialMessage)) return failure("MCP_INITIALIZE_REQUIRED");
        const init = initialMessage.params;
        const projection = await legacyProjector(typeof init.protocolVersion === "string" ? init.protocolVersion : "", init);
        const response = projection.initialized;
        const initialization = {
          protocolVersion: projection.server.getNegotiatedProtocolVersion(),
          capabilities: projection.server.getClientCapabilities(),
          clientInfo: projection.server.getClientVersion(),
        };
        await projection.server.close();
        if (!isJSONRPCResponse(response) || "error" in response || typeof response.result.protocolVersion !== "string") return Response.json(response, { status: 400 });
        const session = await store.initialize(await owner(props), response.result.protocolVersion, { ...initialMessage, params: initialization });
        return Response.json({ ...response, id: initialMessage.id }, { status: 200, headers: { "Mcp-Session-Id": session.id, "Cache-Control": "no-store" } });
      }
      const session = await store.session(sessionId);
      if (!session || !session.active || session.expires_at <= Date.now() || session.absolute_expires_at <= Date.now()) return failure("MCP_SESSION_NOT_FOUND", 404);
      if (session.owner_hash !== await owner(props)) return failure("MCP_SESSION_OWNER_MISMATCH", 403);
      const protocol = request.headers.get("MCP-Protocol-Version");
      if (protocol && protocol !== session.protocol_version) return failure("MCP_PROTOCOL_VERSION_MISMATCH");
      if (!await store.touch(sessionId)) return failure("MCP_SESSION_NOT_FOUND", 404);
      if (request.method === "DELETE") { await store.end(sessionId); return new Response(null, { status: 200 }); }
      if (request.method === "GET") {
        const cursor = request.headers.get("Last-Event-ID");
        if (!cursor) return failure("MCP_RESUME_CURSOR_REQUIRED", 405);
        const event = await store.prepare(
          "SELECT e.* FROM mcp_events e JOIN mcp_operations o ON o.id=e.operation_id WHERE e.id=? AND o.session_id=?", cursor, sessionId,
        ).first<McpEvent>();
        if (!event) return failure("MCP_RESUME_CURSOR_INVALID", 404);
        const op = await store.operation(event.operation_id);
        return op ? stream(store, op, event.sequence) : failure("MCP_RESUME_CURSOR_INVALID", 404);
      }
      if (request.method !== "POST") return failure("MCP_METHOD_NOT_ALLOWED", 405);
      const requests = messages.filter(isJSONRPCRequest);
      if (requests.some(isInitializeRequest)) return failure("MCP_ALREADY_INITIALIZED");
      if (requests.length && !session.initialized) return failure("MCP_INITIALIZE_NOTIFICATION_REQUIRED");
      const initialization: unknown = JSON.parse(await store.readPayload(sessionId, session.initialize_resource));
      const liveExecutor: LiveExecutor = async (member, reader) => {
        if (!member.generated_result || !member.params_resource || !member.input_key) {
          await store.abandonApproved(member); return;
        }
        await requireActiveUser(env.DB, props.userId);
        const params: unknown = JSON.parse(await store.readPayload(sessionId, member.params_resource, member.params_hash));
        if (!object(params) || typeof params.name !== "string" || !generatedCredentialTools.has(params.name)) {
          await store.abandonApproved(member); return;
        }
        const original: JSONRPCRequest = { jsonrpc: "2.0", id: JSON.parse(member.request_id), method: member.method, params };
        return execute(store, request, session, member, original, params, initialization, factory, options,
          { [member.input_key]: { action: "accept", content: { confirm: true } } }, false, reader);
      };
      const read = !Array.isArray(body) && messages.length === 1 ? requests[0] : undefined;
      if (read && (read.method === "tools/list" || read.method === "ping"
        || (read.method === "tools/call" && read.params?.name === "get_account"
        && ACCOUNT_TOOL_CATALOG.get_account.readOnly && !ACCOUNT_TOOL_CATALOG.get_account.destructive))) {
        if (await store.prepare("SELECT 1 FROM mcp_operations WHERE session_id=? AND request_key=?",
          sessionId, await mcpHash(mcpRequestKey(read.id))).first()) return failure("MCP_DUPLICATE_REQUEST_ID", 409);
        const params = { ...read.params };
        if (object(params._meta)) {
          const meta = { ...params._meta };
          for (const key of [PROTOCOL_VERSION_META_KEY, CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, LOG_LEVEL_META_KEY]) delete meta[key];
          params._meta = meta;
        }
        const publicServer = await legacyProjector(session.protocol_version, initialization, factory());
        try {
          return Response.json(await publicServer.dispatch({ ...read, params }), {
            headers: { "Cache-Control": "no-store", "Mcp-Session-Id": sessionId },
          });
        } finally { await publicServer.server.close(); }
      }
      let operations: McpOperation[] = [];
      if (requests.length) {
        try { const reserved = await store.reserve(session, requests, generatedCredentialTools); if (!reserved) return failure("MCP_SESSION_REQUEST_BUDGET", 409); operations = reserved; }
        catch (error) {
          if (error instanceof Error && error.message.includes("UNIQUE constraint failed: mcp_operations.session_id, mcp_operations.request_key")) {
            return failure("MCP_DUPLICATE_REQUEST_ID", 409);
          }
          throw error;
        }
      }
      let requestIndex = 0;
      const responses: Response[] = [];
      const batch = Array.isArray(body);
      const liveResults = new Map<string, JSONRPCMessage>();
      let streaming: McpOperation | undefined;
      const processMessages = async (deliver?: (memberId: string, message: JSONRPCMessage) => Promise<void>) => {
      const outcomes = await Promise.all(messages.map(async (message) => {
        if (isJSONRPCRequest(message)) {
          const op = operations[requestIndex++];
          if (!op) throw new Error("MCP_OPERATION_ADMISSION_FAILED");
          if (message.method === "tools/call") {
            const direct = await execute(store, request, session, op, message, message.params ?? {}, initialization, factory, options, undefined, batch);
            if (direct) {
              if (batch) { if (deliver) await deliver(op.id, direct); else liveResults.set(op.id, direct); streaming = op; }
              else responses.push(Response.json(direct, { headers: { "Cache-Control": "no-store", "Mcp-Session-Id": sessionId } }));
              return;
            }
            const current = await store.operation(op.id);
            if (!current) return failure("MCP_OPERATION_UNAVAILABLE", 503);
            streaming = current;
          } else {
            const nonce = await store.claim(op, true);
            if (!nonce) return failure("MCP_OPERATION_NOT_CLAIMED", 409);
            const publicServer = await legacyProjector(session.protocol_version, initialization, factory());
            let decoded: JSONRPCMessage;
            try { decoded = await publicServer.dispatch(message); }
            catch {
              await store.unknown(op, nonce);
              streaming = op;
              return;
            } finally { await publicServer.server.close(); }
            if (batch) {
              await store.notRetained(op, nonce);
              if (deliver) await deliver(op.id, decoded); else liveResults.set(op.id, decoded);
              streaming = op;
            } else {
              const completed = await store.prepare("UPDATE mcp_operations SET state='complete',reserved_bytes=0 WHERE id=? AND claim_nonce=? AND state='executing' RETURNING id", op.id, nonce).all();
              if (completed.results.length) responses.push(Response.json(decoded, { headers: { "Cache-Control": "no-store", "Mcp-Session-Id": sessionId } }));
            }
          }
        } else if (isJSONRPCResponse(message)) {
          if (typeof message.id !== "string") return failure("MCP_CONFIRMATION_UNKNOWN", 404);
          const match = /^mcp-input\/([a-f0-9-]{36})\/([1-9][0-9]*)$/u.exec(message.id);
          const op = match?.[1] ? await store.prepare("SELECT * FROM mcp_operations WHERE session_id=? AND id=?", sessionId, match[1]).first<McpOperation>() : null;
          if (!op) return failure("MCP_CONFIRMATION_UNKNOWN", 404);
          if (Number(match?.[2]) < op.round || terminalStates.has(op.state) || op.state === "executing" || op.state === "approved") return;
          if (op.server_request_id !== message.id || op.state !== "awaiting" || !op.input_key || !op.params_resource) return failure("MCP_CONFIRMATION_UNKNOWN", 404);
          if (op.deadline <= Date.now()) { await store.materializeExpired(op); return failure("MCP_CONFIRMATION_EXPIRED", 410); }
          const params: unknown = JSON.parse(await store.readPayload(sessionId, op.params_resource, op.params_hash));
          if (!object(params)) throw new Error("MCP_PARAMS_INVALID");
          const original: JSONRPCRequest = { jsonrpc: "2.0", id: JSON.parse(op.request_id), method: op.method, params };
          const answer = "result" in message ? message.result : { action: "cancel" };
          if (op.generated_result && object(answer) && answer.action === "accept" && validConfirmation(answer.content)) {
            if (!await store.approveLive(op)) {
              const nonce = await store.claim(op, false);
              if (nonce) await store.append(op, nonce, { jsonrpc: "2.0", id: original.id, error: {
                code: -32603, message: "確認用の接続が失われました。自動で再実行せず、対象の状態を確認してください。",
                data: { code: "MCP_CONFIRMATION_STREAM_LOST", automaticRetry: false, executionStarted: false },
              } }, "complete");
            }
          } else await execute(store, request, session, op, original, params, initialization, factory, options, { [op.input_key]: answer });
        } else if (message.method === "notifications/initialized") await store.initialized(sessionId);
        else if (message.method === "notifications/cancelled") {
          const id: unknown = message.params?.requestId;
          if (typeof id === "string" || typeof id === "number") await store.cancel(sessionId, id);
        }
      }));
      return outcomes.find((outcome): outcome is Response => outcome instanceof Response);
      };
      if (batch && operations[0]) {
        return stream(store, operations[0], 0, liveResults, liveExecutor, async deliver => { await processMessages(deliver); });
      }
      const rejected = await processMessages();
      if (rejected) return rejected;
      if (streaming) return stream(store, streaming, 0, liveResults, liveExecutor);
      return responses[0] ?? empty();
    } catch (error) {
      if (error instanceof ApiError) return failure(error.code, error.status);
      if (error instanceof Error && error.message.includes("MCP_RETAINED_STORAGE_FULL")) return failure("MCP_RETAINED_STORAGE_FULL", 503);
      return failure("MCP_SESSION_UNAVAILABLE", 503);
    }
  };
}
