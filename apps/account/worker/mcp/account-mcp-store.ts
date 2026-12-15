import type { JSONRPCRequest, RequestId } from "@modelcontextprotocol/server";

export const MCP_IDLE_MS = 30 * 60_000;
export const MCP_ABSOLUTE_MS = 8 * 60 * 60_000;
export const MCP_ROUND_MS = 10 * 60_000;
const CHUNK_BYTES = 256 * 1024;
const encoder = new TextEncoder();
const CHUNK_ENVELOPE = 2 * 4096;
const EVENT_ENVELOPE = 3 * 4096;
const utf8Bytes = (value: string): number => {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length
      && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
};
function payloadCharge(sessionId: string, text: string): number {
  const bytes = utf8Bytes(text);
  return bytes + Math.ceil(bytes / CHUNK_BYTES)
    * (CHUNK_ENVELOPE + 2 * utf8Bytes(sessionId) + 2 * 36);
}
function eventCharge(streamId: string, operationId: string): number {
  return EVENT_ENVELOPE + 2 * utf8Bytes(`${streamId}:${"9".repeat(20)}`)
    + 2 * utf8Bytes(operationId) + 36 + 64;
}
function terminalMessages(id: RequestId): unknown[] {
  const error = (message: string, data: unknown) => ({ jsonrpc: "2.0", id, error: { code: -32603, message, data } });
  return [
    error("操作の結果を確認できません。再実行せず対象の状態を確認してください。", { code: "MCP_OPERATION_RESULT_UNKNOWN", automaticRetry: false }),
    error("処理は完了しましたが、結果は保存していません。再実行せず対象の状態を確認してください。", { code: "MCP_OPERATION_RESULT_NOT_RETAINED", automaticRetry: false }),
    error("確認の有効期限が切れました。", { code: "MCP_CONFIRMATION_EXPIRED" }),
    error("確認用の接続が失われました。自動で再実行せず、対象の状態を確認してください。", { code: "MCP_CONFIRMATION_STREAM_LOST", automaticRetry: false, executionStarted: false }),
    error("保存容量が満杯です。操作は実行していません。", { code: "MCP_RETAINED_STORAGE_FULL", automaticRetry: false, executionStarted: false }),
    { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ code: "USER_CONFIRMATION_DECLINED", message: "利用者が操作を取り消しました。" }) }] } },
  ];
}
function terminalCharge(sessionId: string, streamId: string, operationId: string, id: RequestId): number {
  return Math.max(...terminalMessages(id).map(message => payloadCharge(sessionId, JSON.stringify(message))))
    + eventCharge(streamId, operationId);
}

export type McpSession = {
  id: string; owner_hash: string; protocol_version: string; initialize_resource: string;
  initialized: number; created_at: number; expires_at: number; absolute_expires_at: number;
  active: number; request_count: number; request_bytes: number;
};
export type McpOperation = {
  id: string; session_id: string; request_key: string; request_id: string; method: string;
  params_hash: string; params_resource: string | null; stream_id: string; state: string;
  cancel_requested: number;
  round: number; server_request_id: string | null; input_key: string | null; input_json: string | null;
  claim_nonce: string | null; deadline: number; event_sequence: number;
  approved_reader_nonce: string | null;
  generated_result: number;
  reserved_bytes: number;
};
export type McpEvent = {
  id: string; operation_id: string; sequence: number; resource: string; payload_hash: string;
  payload_parts: number; payload_bytes: number; terminal: number;
};

export async function mcpHash(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
export function mcpRequestKey(id: RequestId): string {
  return JSON.stringify([typeof id, id]);
}

export class McpSessionStore {
  readonly db: D1DatabaseSession;
  statements = 0;
  constructor(db: D1Database) { this.db = db.withSession("first-primary"); }
  prepare(sql: string, ...values: (string | number | null)[]): D1PreparedStatement {
    this.statements += 1;
    return this.db.prepare(sql).bind(...values);
  }

  private payloadStatements(sessionId: string, resource: string, text: string,
    admission?: { operationId: string; nonce: string }): D1PreparedStatement[] {
    const bytes = encoder.encode(text);
    const decoder = new TextDecoder();
    const statements: D1PreparedStatement[] = [];
    for (let offset = 0, part = 0; offset < bytes.byteLength; offset += CHUNK_BYTES, part += 1) {
      const end = Math.min(offset + CHUNK_BYTES, bytes.byteLength);
      const data = decoder.decode(bytes.subarray(offset, end), { stream: end < bytes.byteLength });
      statements.push(admission ? this.prepare(
        `INSERT INTO mcp_payload_chunks(session_id,resource,part,data)
         SELECT ?,?,?,? FROM mcp_operations WHERE id=? AND append_nonce=?`,
        sessionId, resource, part, data, admission.operationId, admission.nonce,
      ) : this.prepare("INSERT INTO mcp_payload_chunks(session_id,resource,part,data) VALUES(?,?,?,?)",
        sessionId, resource, part, data));
    }
    return statements;
  }

  async readPayload(sessionId: string, resource: string, hash?: string, parts?: number): Promise<string> {
    const rows = await this.prepare(
      "SELECT part,data FROM mcp_payload_chunks WHERE session_id=? AND resource=? ORDER BY part",
      sessionId, resource,
    ).all<{ part: number; data: string }>();
    if (!rows.results.length || (parts !== undefined && rows.results.length !== parts)
      || rows.results.some((row, index) => row.part !== index)) throw new Error("MCP_PAYLOAD_INCOMPLETE");
    const text = rows.results.map(row => row.data).join("");
    if (hash !== undefined && await mcpHash(text) !== hash) throw new Error("MCP_PAYLOAD_HASH_MISMATCH");
    return text;
  }

  async initialize(ownerHash: string, protocol: string, request: JSONRPCRequest): Promise<McpSession> {
    const id = crypto.randomUUID(), resource = crypto.randomUUID(), stream = crypto.randomUUID(), time = Date.now();
    const text = JSON.stringify(request.params ?? {});
    const rawKey = mcpRequestKey(request.id);
    if (encoder.encode(rawKey).byteLength > 1048576) throw new Error("MCP_SESSION_REQUEST_BUDGET");
    const requestKey = await mcpHash(rawKey);
    const statements = [this.prepare(
      `INSERT INTO mcp_sessions(id,owner_hash,protocol_version,initialize_resource,created_at,expires_at,
        absolute_expires_at,request_count,request_bytes) VALUES(?,?,?,?,?,?,?,1,?)`,
      id, ownerHash, protocol, resource, time, time + MCP_IDLE_MS, time + MCP_ABSOLUTE_MS,
      encoder.encode(rawKey).byteLength,
    ), this.prepare("INSERT INTO mcp_streams(id,session_id)VALUES(?,?)", stream, id),
      ...this.payloadStatements(id, resource, text), this.prepare(
      `INSERT INTO mcp_operations(id,session_id,request_key,request_id,method,params_hash,stream_id,state,deadline)
       VALUES(?,?,?,?,?,?,?,'complete',?)`,
      crypto.randomUUID(), id, requestKey, JSON.stringify(request.id), "initialize", await mcpHash(text),
      stream, time + MCP_IDLE_MS,
    )];
    await this.db.batch(statements);
    const session = await this.session(id);
    if (!session) throw new Error("MCP_SESSION_INITIALIZE_FAILED");
    return session;
  }

  session(id: string): Promise<McpSession | null> {
    return this.prepare("SELECT * FROM mcp_sessions WHERE id=?", id).first<McpSession>();
  }
  async touch(id: string): Promise<boolean> {
    const result = await this.prepare(
      `UPDATE mcp_sessions SET expires_at=MIN(absolute_expires_at,?) WHERE id=? AND active=1
       AND expires_at>? AND absolute_expires_at>? RETURNING id`, Date.now() + MCP_IDLE_MS, id, Date.now(), Date.now(),
    ).all();
    return result.results.length === 1;
  }
  async initialized(id: string): Promise<void> {
    await this.prepare("UPDATE mcp_sessions SET initialized=1 WHERE id=? AND active=1", id).run();
  }

  async reserve(session: McpSession, requests: JSONRPCRequest[], generatedNames: ReadonlySet<string> = new Set()): Promise<McpOperation[] | null> {
    const nonce = crypto.randomUUID(), stream = crypto.randomUUID(), time = Date.now();
    const requestBytes = requests.reduce((sum, request) => sum + encoder.encode(mcpRequestKey(request.id)).byteLength, 0);
    const statements = [this.prepare(
      `UPDATE mcp_sessions SET admission_nonce=?,request_count=request_count+?,request_bytes=request_bytes+?
       WHERE id=? AND active=1 AND initialized=1 AND expires_at>? AND absolute_expires_at>?
       AND request_count+?<=4096 AND request_bytes+?<=1048576 RETURNING id`,
      nonce, requests.length, requestBytes, session.id, time, time, requests.length, requestBytes,
    )];
    statements.push(this.prepare(
      "INSERT INTO mcp_streams(id,session_id)SELECT ?,id FROM mcp_sessions WHERE id=? AND admission_nonce=?",
      stream, session.id, nonce,
    ));
    const ids: string[] = [];
    for (const request of requests) {
      const id = crypto.randomUUID(); ids.push(id);
      statements.push(this.prepare(
        `INSERT INTO mcp_operations(id,session_id,request_key,request_id,method,params_hash,stream_id,state,deadline,generated_result,reserved_bytes)
         SELECT ?,id,?,?,?,?,?,'reserved',?,?,? FROM mcp_sessions WHERE id=? AND admission_nonce=?`,
        id, await mcpHash(mcpRequestKey(request.id)), JSON.stringify(request.id), request.method,
        await mcpHash(JSON.stringify(request.params ?? {})), stream, time + MCP_ROUND_MS,
        request.method === "tools/call" && typeof request.params?.name === "string" && generatedNames.has(request.params.name) ? 1 : 0,
        terminalCharge(session.id, stream, id, request.id),
        session.id, nonce,
      ));
    }
    const result = await this.db.batch(statements);
    if (result[0]?.results.length !== 1) return null;
    const operations: McpOperation[] = [];
    for (const id of ids) {
      const op = await this.operation(id);
      if (!op) throw new Error("MCP_OPERATION_ADMISSION_FAILED");
      operations.push(op);
    }
    return operations;
  }
  operation(id: string): Promise<McpOperation | null> {
    return this.prepare("SELECT * FROM mcp_operations WHERE id=?", id).first<McpOperation>();
  }

  async claim(op: McpOperation, initial: boolean | "approved", reader?: string): Promise<string | null> {
    const nonce = crypto.randomUUID(), time = Date.now();
    const result = await this.prepare(
      `UPDATE mcp_operations SET state='executing',claim_nonce=?,deadline=? WHERE id=? AND state=?
       AND cancel_requested=0 AND round=? AND deadline>?
       AND (? IS NULL OR (approved_reader_nonce=? AND EXISTS(SELECT 1 FROM mcp_streams st
         WHERE st.id=stream_id AND st.reader_nonce=? AND st.reader_until>?)))
       AND EXISTS(SELECT 1 FROM mcp_sessions s WHERE s.id=session_id
       AND s.active=1 AND s.expires_at>? AND s.absolute_expires_at>?) RETURNING id`,
      nonce, time + MCP_ROUND_MS, op.id, initial === "approved" ? "approved" : initial ? "reserved" : "awaiting",
      op.round, time, initial === "approved" ? reader ?? "" : null, reader ?? null, reader ?? null, time, time, time,
    ).all();
    return result.results.length === 1 ? nonce : null;
  }

  async approveLive(op: McpOperation): Promise<boolean> {
    const time = Date.now();
    const result = await this.prepare(
      `UPDATE mcp_operations SET state='approved',approved_reader_nonce=(SELECT reader_nonce FROM mcp_streams WHERE id=stream_id),
       deadline=MIN(deadline,(SELECT reader_until FROM mcp_streams WHERE id=stream_id))
       WHERE id=? AND state='awaiting' AND round=? AND cancel_requested=0 AND deadline>?
       AND EXISTS(SELECT 1 FROM mcp_streams st WHERE st.id=stream_id AND st.reader_nonce IS NOT NULL AND st.reader_until>?)
       AND EXISTS(SELECT 1 FROM mcp_sessions s WHERE s.id=session_id AND s.active=1 AND s.expires_at>? AND s.absolute_expires_at>?) RETURNING id`,
      op.id, op.round, time, time, time, time,
    ).all();
    return result.results.length === 1;
  }

  async abandonApproved(op: McpOperation): Promise<void> {
    const nonce = crypto.randomUUID();
    const claimed = await this.prepare(
      `UPDATE mcp_operations SET state='executing',claim_nonce=? WHERE id=? AND state='approved'
       AND approved_reader_nonce=? AND cancel_requested=0 RETURNING id`, nonce, op.id, op.approved_reader_nonce,
    ).all();
    if (claimed.results.length) await this.unknown(op, nonce);
  }

  async notRetained(op: McpOperation, nonce: string): Promise<boolean> {
    return this.append(op, nonce, { jsonrpc: "2.0", id: JSON.parse(op.request_id), error: {
      code: -32603, message: "処理は完了しましたが、結果は保存していません。再実行せず対象の状態を確認してください。",
      data: { code: "MCP_OPERATION_RESULT_NOT_RETAINED", automaticRetry: false },
    } }, "complete");
  }

  async append(op: McpOperation, nonce: string, message: unknown, nextState: string,
    input?: { key: string; request: unknown; serverId: string; paramsText: string }): Promise<boolean> {
    const text = JSON.stringify(message), resource = crypto.randomUUID(), hash = await mcpHash(text);
    const appendNonce = crypto.randomUUID();
    const admission = { operationId: op.id, nonce: appendNonce };
    const payload = this.payloadStatements(op.session_id, resource, text, admission);
    const paramsResource = op.params_resource ?? (input ? crypto.randomUUID() : null);
    const params = input && !op.params_resource && paramsResource
      ? this.payloadStatements(op.session_id, paramsResource, input.paramsText, admission) : [];
    const terminal = terminalCharge(op.session_id, op.stream_id, op.id, JSON.parse(op.request_id));
    const roundCharge = input ? payloadCharge(op.session_id, text) + eventCharge(op.stream_id, op.id)
      + utf8Bytes(JSON.stringify(input.request)) + utf8Bytes(input.key) + 2 * utf8Bytes(input.serverId) : 0;
    const reserved = input ? op.params_resource
      ? op.reserved_bytes - roundCharge : terminal + (8 - op.round - 1) * roundCharge : 0;
    if (reserved < 0 || (input && reserved < terminal)) throw new Error("MCP_RETAINED_STORAGE_FULL");
    const statements = [this.prepare(
      `UPDATE mcp_operations SET state=?,params_resource=?,round=round+?,server_request_id=?,
       input_key=?,input_json=?,deadline=?,append_nonce=?,reserved_bytes=?
       WHERE id=? AND state='executing' AND claim_nonce=? AND cancel_requested=0 RETURNING id`,
      nextState, paramsResource, input ? 1 : 0, input?.serverId ?? op.server_request_id,
      input?.key ?? op.input_key, input ? JSON.stringify(input.request) : op.input_json,
      Date.now() + MCP_ROUND_MS, appendNonce, reserved, op.id, nonce,
    ), this.prepare(
      `UPDATE mcp_streams SET event_sequence=event_sequence+1 WHERE id=?
       AND EXISTS(SELECT 1 FROM mcp_operations WHERE id=? AND append_nonce=?)`,
      op.stream_id, op.id, appendNonce,
    ), this.prepare(
      `UPDATE mcp_operations SET event_sequence=(SELECT event_sequence FROM mcp_streams WHERE id=stream_id)
       WHERE id=? AND append_nonce=?`, op.id, appendNonce,
    ), ...params, ...payload, this.prepare(
      `INSERT INTO mcp_events(id,operation_id,sequence,resource,payload_hash,payload_parts,payload_bytes,terminal)
       SELECT stream_id||':'||event_sequence,id,event_sequence,?,?,?,?,? FROM mcp_operations WHERE id=? AND append_nonce=? AND state=?`,
      resource, hash, payload.length, encoder.encode(text).byteLength,
      input ? 0 : 1, op.id, appendNonce, nextState,
    )];
    const result = await this.db.batch(statements);
    return result[0]?.results.length === 1;
  }

  async unknown(op: McpOperation, nonce: string): Promise<void> {
    await this.append(op, nonce, {
      jsonrpc: "2.0", id: JSON.parse(op.request_id), error: {
        code: -32603, message: "操作の結果を確認できません。再実行せず対象の状態を確認してください。",
        data: { code: "MCP_OPERATION_RESULT_UNKNOWN", automaticRetry: false },
      },
    }, "unknown");
  }

  async capacityRejected(op: McpOperation, nonce: string): Promise<void> {
    await this.append(op, nonce, { jsonrpc: "2.0", id: JSON.parse(op.request_id), error: {
      code: -32603, message: "保存容量が満杯です。操作は実行していません。",
      data: { code: "MCP_RETAINED_STORAGE_FULL", automaticRetry: false, executionStarted: false },
    } }, "complete");
  }

  async materializeExpired(op: McpOperation): Promise<void> {
    if (op.deadline > Date.now()) return;
    if (op.state === "approved") await this.abandonApproved(op);
    else if (op.state === "executing" && op.claim_nonce) await this.unknown(op, op.claim_nonce);
    else if (op.state === "awaiting" || op.state === "reserved") {
      const nonce = crypto.randomUUID();
      const claimed = await this.prepare(
        "UPDATE mcp_operations SET state='executing',claim_nonce=? WHERE id=? AND state=? AND deadline<=? RETURNING id",
        nonce, op.id, op.state, Date.now(),
      ).all();
      if (claimed.results.length) await this.append(op, nonce, {
        jsonrpc: "2.0", id: JSON.parse(op.request_id), error: {
          code: -32603, message: "確認の有効期限が切れました。", data: { code: "MCP_CONFIRMATION_EXPIRED" },
        },
      }, "expired");
    }
  }

  async cancel(sessionId: string, requestId: RequestId): Promise<void> {
    await this.prepare(
      `UPDATE mcp_operations SET cancel_requested=1,state='cancelled',reserved_bytes=0 WHERE session_id=? AND request_key=?
       AND state IN('reserved','awaiting','approved','executing')`,
      sessionId, await mcpHash(mcpRequestKey(requestId)),
    ).run();
  }
  async end(sessionId: string): Promise<void> {
    await this.db.batch([
      this.prepare("UPDATE mcp_sessions SET active=0 WHERE id=?", sessionId),
      this.prepare("UPDATE mcp_operations SET cancel_requested=1,state='cancelled',reserved_bytes=0 WHERE session_id=? AND state IN('reserved','awaiting','approved','executing')", sessionId),
    ]);
  }
}

export async function cleanupMcpSessions(db: D1Database): Promise<number> {
  const store = new McpSessionStore(db), time = Date.now();
  await store.prepare(
    `UPDATE mcp_operations SET state='cancelled',cancel_requested=1,reserved_bytes=0 WHERE rowid IN(
       SELECT o.rowid FROM mcp_operations o JOIN mcp_sessions s ON s.id=o.session_id
       WHERE o.state IN('reserved','awaiting','approved')
       AND (s.active=0 OR s.expires_at<=? OR s.absolute_expires_at<=?) LIMIT 1000)`, time, time,
  ).run();
  const running = await store.prepare(
    "SELECT * FROM mcp_operations WHERE state='executing' AND deadline<=? LIMIT 10", time,
  ).all<McpOperation>();
  for (const op of running.results) await store.materializeExpired(op);
  const chunks = await store.prepare(
    `DELETE FROM mcp_payload_chunks WHERE rowid IN(
       SELECT p.rowid FROM mcp_sessions s CROSS JOIN mcp_payload_chunks p ON p.session_id=s.id WHERE s.expires_at<=?
       UNION ALL
       SELECT p.rowid FROM mcp_sessions s CROSS JOIN mcp_payload_chunks p ON p.session_id=s.id WHERE s.absolute_expires_at<=?
       UNION ALL
       SELECT p.rowid FROM mcp_sessions s CROSS JOIN mcp_payload_chunks p ON p.session_id=s.id WHERE s.active=0
       UNION ALL
       SELECT p.rowid FROM mcp_operations o CROSS JOIN mcp_payload_chunks p
         ON p.session_id=o.session_id AND p.resource=o.params_resource
       WHERE o.params_resource IS NOT NULL AND o.state IN('complete','unknown','expired','cancelled')
       LIMIT 32) RETURNING rowid`, time, time,
  ).all();
  await store.prepare(
    `UPDATE mcp_operations SET params_resource=NULL WHERE rowid IN(
       SELECT o.rowid FROM mcp_operations o
       WHERE o.params_resource IS NOT NULL AND o.state IN('complete','unknown','expired','cancelled')
       AND NOT EXISTS(SELECT 1 FROM mcp_payload_chunks p WHERE p.session_id=o.session_id AND p.resource=o.params_resource)
       LIMIT 1000)`,
  ).run();
  await store.prepare(
    `DELETE FROM mcp_events WHERE rowid IN(SELECT e.rowid FROM mcp_events e
       JOIN mcp_operations o ON o.id=e.operation_id JOIN mcp_sessions s ON s.id=o.session_id
       WHERE s.active=0 OR s.expires_at<=? OR s.absolute_expires_at<=? LIMIT 1000)`, time, time,
  ).run();
  await store.prepare(
    `DELETE FROM mcp_operations WHERE rowid IN(SELECT o.rowid FROM mcp_operations o
       JOIN mcp_sessions s ON s.id=o.session_id WHERE (s.active=0 OR s.expires_at<=? OR s.absolute_expires_at<=?)
       AND o.state!='executing' AND NOT EXISTS(SELECT 1 FROM mcp_events e WHERE e.operation_id=o.id) LIMIT 1000)`, time, time,
  ).run();
  await store.prepare(
    `DELETE FROM mcp_streams WHERE rowid IN(SELECT st.rowid FROM mcp_streams st
       JOIN mcp_sessions s ON s.id=st.session_id WHERE (s.active=0 OR s.expires_at<=? OR s.absolute_expires_at<=?)
       AND NOT EXISTS(SELECT 1 FROM mcp_operations o WHERE o.stream_id=st.id) LIMIT 1000)`, time, time,
  ).run();
  await store.prepare(
    `DELETE FROM mcp_sessions WHERE rowid IN(SELECT s.rowid FROM mcp_sessions s
       WHERE (s.active=0 OR s.expires_at<=? OR s.absolute_expires_at<=?)
       AND NOT EXISTS(SELECT 1 FROM mcp_payload_chunks p WHERE p.session_id=s.id)
       AND NOT EXISTS(SELECT 1 FROM mcp_streams st WHERE st.session_id=s.id)
       AND NOT EXISTS(SELECT 1 FROM mcp_operations o WHERE o.session_id=s.id) LIMIT 1000)`, time, time,
  ).run();
  return chunks.results.length;
}
