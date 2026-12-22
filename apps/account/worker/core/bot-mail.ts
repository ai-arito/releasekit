import { z } from "zod";
import type { Bindings } from "../types";
import { ApiError } from "./http";

const DEFAULT_BOT_MAIL_LOCAL_PART = "mei";
const MAX_RAW_EMAIL_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_BODY_CHARS = 200_000;
const MAX_HTML_BODY_CHARS = 300_000;
const MAX_MIME_DEPTH = 4;

const LOCAL_PART_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/u;
const GENERAL_EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u;

export const BOT_MAIL_TOOL_NAMES = [
  "bot_mail_list_messages",
  "bot_mail_get_message",
  "bot_mail_send_message",
  "bot_mail_delete_message",
] as const;

export type BotMailToolName = (typeof BOT_MAIL_TOOL_NAMES)[number];

export function isBotMailToolName(name: string): name is BotMailToolName {
  return (BOT_MAIL_TOOL_NAMES as readonly string[]).includes(name);
}

export const BOT_MAIL_TOOL_CATALOG: Record<
  BotMailToolName,
  {
    title: string;
    description: (domain: string) => string;
    requiredScope: "bot_mail.read" | "bot_mail.write";
    readOnly: boolean;
    destructive: boolean;
    requireConfirmation: boolean;
  }
> = {
  bot_mail_list_messages: {
    title: "Botメール一覧を取得",
    description: (domain) => `${domain} で送受信したメールの一覧を新しい順で取得します。`,
    requiredScope: "bot_mail.read",
    readOnly: true,
    destructive: false,
    requireConfirmation: false,
  },
  bot_mail_get_message: {
    title: "Botメール本文を取得",
    description: (domain) => `指定したIDの ${domain} メールのヘッダーと本文を取得します。`,
    requiredScope: "bot_mail.read",
    readOnly: true,
    destructive: false,
    requireConfirmation: false,
  },
  bot_mail_send_message: {
    title: "Botメールを送信",
    description: (domain) => `${domain} の任意のアドレスから指定宛先へメールを送信し、送信履歴を保存します。`,
    requiredScope: "bot_mail.write",
    readOnly: false,
    destructive: false,
    requireConfirmation: true,
  },
  bot_mail_delete_message: {
    title: "Botメールを削除",
    description: (domain) => `指定したIDの ${domain} メールを保存領域から削除します。`,
    requiredScope: "bot_mail.write",
    readOnly: false,
    destructive: true,
    requireConfirmation: true,
  },
};

export const BOT_MAIL_TOOL_INPUT_SCHEMAS = {
  bot_mail_list_messages: z.object({
    direction: z.enum(["inbound", "outbound", "all"]).optional(),
    to: z.string().trim().min(1).max(320).optional(),
    from: z.string().trim().min(1).max(320).optional(),
    unreadOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    beforeCreatedAt: z.number().int().positive().optional(),
  }).strict(),
  bot_mail_get_message: z.object({
    id: z.string().trim().min(1).max(128),
    markRead: z.boolean().optional(),
  }).strict(),
  bot_mail_send_message: z.object({
    from: z.string().trim().min(1).max(320).optional(),
    fromName: z.string().trim().min(1).max(120).optional(),
    to: z.string().trim().min(3).max(320),
    subject: z.string().trim().min(1).max(998),
    text: z.string().max(MAX_TEXT_BODY_CHARS).optional(),
    html: z.string().max(MAX_HTML_BODY_CHARS).optional(),
    replyTo: z.string().trim().min(3).max(320).optional(),
    inReplyTo: z.string().trim().min(1).max(998).optional(),
    references: z.string().trim().min(1).max(4000).optional(),
  }).strict().refine(
    (value) => (value.text !== undefined && value.text.length > 0) || (value.html !== undefined && value.html.length > 0),
    { message: "text または html のいずれかを指定してください。" },
  ),
  bot_mail_delete_message: z.object({
    id: z.string().trim().min(1).max(128),
  }).strict(),
} as const;

export function getBotMailDomain(env: Pick<Bindings, "BOT_MAIL_DOMAIN">): string | null {
  const configured = typeof env.BOT_MAIL_DOMAIN === "string" ? env.BOT_MAIL_DOMAIN.trim().toLowerCase() : "";
  return configured || null;
}

export function getOwnedBotMailDomain(
  env: Pick<Bindings, "BOT_MAIL_OWNER_USER_ID" | "BOT_MAIL_DOMAIN">,
  userId: string,
): string | null {
  const ownerId = typeof env.BOT_MAIL_OWNER_USER_ID === "string" ? env.BOT_MAIL_OWNER_USER_ID.trim() : "";
  return ownerId.length > 0 && userId === ownerId ? getBotMailDomain(env) : null;
}

export function requireBotMailOwner(env: Bindings, userId: string): string {
  const domain = getOwnedBotMailDomain(env, userId);
  if (domain === null) throw new ApiError(403, "BOT_MAIL_UNAVAILABLE", "Botメールを利用できません。");
  return domain;
}

function extractEmailAddress(raw: string): string {
  const trimmed = raw.trim();
  const angleMatch = /<([^<>@\s]+@[^<>@\s]+)>/u.exec(trimmed);
  return (angleMatch?.[1] ?? trimmed).trim().toLowerCase();
}

export function isBotMailAddress(address: string, domain: string): boolean {
  const normalized = extractEmailAddress(address);
  const atIndex = normalized.lastIndexOf("@");
  if (atIndex <= 0) return false;
  const local = normalized.slice(0, atIndex);
  const host = normalized.slice(atIndex + 1);
  if (host !== domain.toLowerCase()) return false;
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  return LOCAL_PART_PATTERN.test(local);
}

function normalizeCharset(raw: string | undefined): string {
  const lower = (raw ?? "utf-8").trim().replaceAll(/^["']|["']$/gu, "").toLowerCase();
  if (!lower || lower === "utf8" || lower === "us-ascii" || lower === "ascii") return "utf-8";
  return lower;
}

function decodeBytes(bytes: Uint8Array, charset?: string): string {
  const label = normalizeCharset(charset);
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

function decodeBase64ToBytes(input: string): Uint8Array {
  const cleaned = input.replaceAll(/[^A-Za-z0-9+/=]/gu, "");
  try {
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return new TextEncoder().encode(input);
  }
}

function decodeQuotedPrintableToBytes(input: string, underscoreAsSpace = false): Uint8Array {
  const unfolded = input.replaceAll(/=\r?\n/gu, "");
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i += 1) {
    const ch = unfolded[i];
    if (ch === undefined) continue;
    if (underscoreAsSpace && ch === "_") {
      out.push(0x20);
      continue;
    }
    if (ch === "=" && i + 2 < unfolded.length && /^[0-9A-Fa-f]{2}$/u.test(unfolded.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
      continue;
    }
    out.push(ch.charCodeAt(0) & 0xff);
  }
  return new Uint8Array(out);
}

function decodeMimeWords(value: string): string {
  // Collapse whitespace between adjacent RFC 2047 encoded words.
  const collapsed = value.replaceAll(/(\?=)[ \t]+(=\?)/gu, "$1$2");
  return collapsed.replaceAll(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/gu,
    (_match, charset: string, encoding: string, encodedText: string) => {
      const bytes = encoding.toUpperCase() === "B"
        ? decodeBase64ToBytes(encodedText)
        : decodeQuotedPrintableToBytes(encodedText, true);
      return decodeBytes(bytes, charset);
    },
  );
}

function parseHeadersBlock(rawHeaders: string): Map<string, string> {
  const unfolded = rawHeaders.replaceAll(/\r?\n[ \t]+/gu, " ");
  const headers = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/u)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!headers.has(key)) headers.set(key, val);
  }
  return headers;
}

function splitHeaderAndBody(rawText: string): { headers: Map<string, string>; body: string } {
  const crlfIdx = rawText.indexOf("\r\n\r\n");
  const lfIdx = rawText.indexOf("\n\n");
  let splitIdx = -1;
  let sepLen = 0;
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
    splitIdx = crlfIdx;
    sepLen = 4;
  } else if (lfIdx !== -1) {
    splitIdx = lfIdx;
    sepLen = 2;
  }
  if (splitIdx === -1) {
    return { headers: parseHeadersBlock(rawText), body: "" };
  }
  return {
    headers: parseHeadersBlock(rawText.slice(0, splitIdx)),
    body: rawText.slice(splitIdx + sepLen),
  };
}

function parseContentType(headerValue: string | undefined): {
  mimeType: string;
  charset?: string;
  boundary?: string;
} {
  if (!headerValue) return { mimeType: "text/plain" };
  const parts = headerValue.split(";");
  const mimeType = (parts[0] ?? "text/plain").trim().toLowerCase();
  let charset: string | undefined;
  let boundary: string | undefined;
  for (const param of parts.slice(1)) {
    const eq = param.indexOf("=");
    if (eq <= 0) continue;
    const key = param.slice(0, eq).trim().toLowerCase();
    const val = param.slice(eq + 1).trim().replaceAll(/^["']|["']$/gu, "");
    if (key === "charset") charset = val;
    if (key === "boundary") boundary = val;
  }
  return { mimeType, charset, boundary };
}

function decodeBodyText(body: string, transferEncoding: string | undefined, charset: string | undefined): string {
  const enc = (transferEncoding ?? "").trim().toLowerCase();
  if (enc === "base64") {
    return decodeBytes(decodeBase64ToBytes(body), charset);
  }
  if (enc === "quoted-printable") {
    return decodeBytes(decodeQuotedPrintableToBytes(body, false), charset);
  }
  // Treat raw latin1 string bytes as charset bytes so UTF-8 / ISO-2022-JP / Shift_JIS decode accurately.
  const bytes = new Uint8Array(body.length);
  for (let i = 0; i < body.length; i += 1) {
    bytes[i] = body.charCodeAt(i) & 0xff;
  }
  return decodeBytes(bytes, charset);
}

function extractBodiesFromEntity(
  headers: Map<string, string>,
  body: string,
  depth: number,
): { textBody: string | null; htmlBody: string | null } {
  if (depth > MAX_MIME_DEPTH) return { textBody: null, htmlBody: null };
  const ct = parseContentType(headers.get("content-type"));
  if (ct.mimeType.startsWith("multipart/") && ct.boundary) {
    const marker = `--${ct.boundary}`;
    const sections = body.split(marker).slice(1);
    let textBody: string | null = null;
    let htmlBody: string | null = null;
    for (const section of sections) {
      if (section.startsWith("--")) break;
      const trimmedSection = section.replace(/^\r?\n/u, "").replace(/\r?\n$/u, "");
      const sub = splitHeaderAndBody(trimmedSection);
      const disp = (sub.headers.get("content-disposition") ?? "").toLowerCase();
      if (disp.startsWith("attachment")) continue;
      const nested = extractBodiesFromEntity(sub.headers, sub.body, depth + 1);
      if (textBody === null && nested.textBody !== null) textBody = nested.textBody;
      if (htmlBody === null && nested.htmlBody !== null) htmlBody = nested.htmlBody;
      if (textBody !== null && htmlBody !== null) break;
    }
    return { textBody, htmlBody };
  }
  const transferEncoding = headers.get("content-transfer-encoding");
  if (ct.mimeType === "text/plain") {
    return { textBody: decodeBodyText(body, transferEncoding, ct.charset), htmlBody: null };
  }
  if (ct.mimeType === "text/html") {
    return { textBody: null, htmlBody: decodeBodyText(body, transferEncoding, ct.charset) };
  }
  return { textBody: null, htmlBody: null };
}

async function readBoundedStream(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) break;
      if (value.byteLength <= remaining) {
        chunks.push(value);
        total += value.byteLength;
      } else {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function bytesToLatin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  const step = 16_384;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    parts.push(String.fromCharCode(...slice));
  }
  return parts.join("");
}

function clampString(value: string | null, maxChars: number): string | null {
  if (value === null) return null;
  return value.length <= maxChars ? value : value.slice(0, maxChars);
}

export type BotInboundEmailMessage = Pick<
  ForwardableEmailMessage,
  "from" | "to" | "headers" | "raw" | "rawSize"
>;

export async function handleBotInboundEmail(
  message: BotInboundEmailMessage,
  env: Pick<Bindings, "DB" | "BOT_MAIL_DOMAIN">,
): Promise<boolean> {
  const domain = getBotMailDomain(env);
  if (domain === null || !isBotMailAddress(message.to, domain)) return false;

  const rawBytes = await readBoundedStream(message.raw, MAX_RAW_EMAIL_BYTES);
  const rawLatin1 = bytesToLatin1(rawBytes);
  const { headers, body } = splitHeaderAndBody(rawLatin1);
  const { textBody, htmlBody } = extractBodiesFromEntity(headers, body, 0);

  const headerValue = (name: string): string | null => {
    const fromHeaders = message.headers?.get(name);
    if (fromHeaders && fromHeaders.trim().length > 0) return decodeMimeWords(fromHeaders.trim());
    const parsed = headers.get(name.toLowerCase());
    return parsed && parsed.trim().length > 0 ? decodeMimeWords(parsed.trim()) : null;
  };

  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const envelopeFrom = extractEmailAddress(message.from);
  const envelopeTo = extractEmailAddress(message.to);
  await insertMessage(env.DB, {
    id, direction: "inbound", envelope_from: envelopeFrom, envelope_to: envelopeTo,
    from_header: headerValue("from") ?? envelopeFrom,
    to_header: headerValue("to") ?? envelopeTo,
    reply_to: headerValue("reply-to"),
    subject: headerValue("subject") ?? "(件名なし)",
    message_id: headerValue("message-id"),
    in_reply_to: headerValue("in-reply-to"),
    references_header: headerValue("references"),
    text_body: textBody, html_body: htmlBody, raw_size: message.rawSize,
    auth_results: firstAuthenticationResults(
      message.headers?.get("Authentication-Results") ?? headers.get("authentication-results") ?? null,
    ).raw,
    read_at: null, created_at: createdAt,
  });
  return true;
}

type BotMailRow = {
  id: string;
  direction: "inbound" | "outbound";
  envelope_from: string;
  envelope_to: string;
  from_header: string;
  to_header: string;
  reply_to: string | null;
  subject: string;
  message_id: string | null;
  in_reply_to: string | null;
  references_header: string | null;
  text_body: string | null;
  html_body: string | null;
  raw_size: number;
  auth_results: string | null;
  read_at: number | null;
  created_at: number;
};

function insertMessage(db: D1Database, row: BotMailRow) {
  return db.prepare(
    `INSERT INTO bot_mail_messages (
      id, direction, envelope_from, envelope_to, from_header, to_header,
      reply_to, subject, message_id, in_reply_to, references_header,
      text_body, html_body, raw_size, auth_results, read_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    row.id, row.direction, row.envelope_from, row.envelope_to, row.from_header, row.to_header,
    row.reply_to, row.subject, row.message_id, row.in_reply_to, row.references_header,
    clampString(row.text_body, MAX_TEXT_BODY_CHARS),
    clampString(row.html_body, MAX_HTML_BODY_CHARS),
    row.raw_size, row.auth_results, row.read_at, row.created_at,
  ).run();
}

function makeSnippet(textBody: string | null, htmlBody: string | null): string {
  const source = textBody ?? (htmlBody ? htmlBody.replaceAll(/<[^>]+>/gu, " ") : "");
  const collapsed = source.replaceAll(/\s+/gu, " ").trim();
  return collapsed.length <= 160 ? collapsed : `${collapsed.slice(0, 160)}...`;
}

// Fetch joins repeated headers with commas. Only the first field supplies verdicts.
function firstAuthenticationResults(value: string | null) {
  if (value === null) return { raw: null, visible: "" };
  const header = value.slice(0, 2_000);
  let quoted = false;
  let depth = 0;
  let visible = "";
  let index = 0;
  for (; index < header.length; index++) {
    const char = header[index];
    if (quoted || depth > 0) {
      if (char === "\\") index++;
      else if (quoted) quoted = char !== '"';
      else if (char === "(") depth++;
      else if (char === ")") depth--;
      continue;
    }
    if (char === ",") break;
    if (char === '"') quoted = true;
    if (char === "(") depth++;
    visible += quoted || depth > 0 ? " " : char;
  }
  return { raw: header.slice(0, index), visible };
}

function parseAuthenticationResults(value: string | null) {
  const { raw, visible } = firstAuthenticationResults(value);
  const result = (pattern: RegExp) => visible.match(pattern)?.[1]?.toLowerCase() ?? null;
  return {
    raw,
    dmarc: result(/(?:^|;)\s*dmarc\s*=\s*([a-z]+)\b/iu),
    spf: result(/(?:^|;)\s*spf\s*=\s*([a-z]+)\b/iu),
    dkim: result(/(?:^|;)\s*dkim\s*=\s*([a-z]+)\b/iu),
  };
}

export async function purgeExpiredBotMailMessages(
  db: D1Database,
  current = Date.now(),
  { retentionMs = 90 * 24 * 60 * 60 * 1000, maxMessages = 5_000 } = {},
) {
  const [expired, overflow] = await db.batch([
    db.prepare("DELETE FROM bot_mail_messages WHERE created_at < ?").bind(current - retentionMs),
    db.prepare(`DELETE FROM bot_mail_messages WHERE id IN (
      SELECT id FROM bot_mail_messages ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?
    )`).bind(maxMessages),
  ]);
  return { expiredDeleted: expired!.meta.changes, overflowDeleted: overflow!.meta.changes };
}

function messageView(row: BotMailRow, detailed: boolean) {
  return {
    id: row.id,
    direction: row.direction,
    authentication: row.direction === "inbound" ? parseAuthenticationResults(row.auth_results) : null,
    from: row.from_header,
    envelopeFrom: row.envelope_from,
    to: row.to_header,
    envelopeTo: row.envelope_to,
    ...(detailed && { replyTo: row.reply_to }),
    subject: row.subject,
    ...(!detailed && { snippet: makeSnippet(row.text_body, row.html_body) }),
    messageId: row.message_id,
    inReplyTo: row.in_reply_to,
    ...(detailed && { references: row.references_header, textBody: row.text_body, htmlBody: row.html_body }),
    rawSize: row.raw_size,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

function parseBotInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  return parsed.data;
}

export async function executeBotMailTool(
  env: Bindings,
  userId: string,
  name: BotMailToolName,
  rawInput: unknown,
): Promise<unknown> {
  const domain = requireBotMailOwner(env, userId);

  if (name === "bot_mail_list_messages") {
    const input = parseBotInput(BOT_MAIL_TOOL_INPUT_SCHEMAS.bot_mail_list_messages, rawInput);
    const { direction = "all", to, from, unreadOnly = false, limit = 20, beforeCreatedAt } = input;

    const conditions: string[] = [];
    const params: (string | number)[] = [];
    function filter(condition: string, ...values: (string | number)[]) {
      conditions.push(condition);
      params.push(...values);
    }
    if (direction !== "all") filter("direction = ?", direction);
    if (to) filter("envelope_to LIKE ?", `%${to.toLowerCase()}%`);
    if (from) {
      const pattern = `%${from.toLowerCase()}%`;
      filter("(envelope_from LIKE ? OR LOWER(from_header) LIKE ?)", pattern, pattern);
    }
    if (unreadOnly) filter("read_at IS NULL");
    if (beforeCreatedAt !== undefined) filter("created_at < ?", beforeCreatedAt);
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT id, direction, envelope_from, envelope_to, from_header, to_header,
      subject, message_id, in_reply_to, text_body, html_body, raw_size, auth_results, read_at, created_at
      FROM bot_mail_messages
      ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT ?`;
    const rows = await env.DB.prepare(sql).bind(...params, limit).all<BotMailRow>();
    const messages = (rows.results ?? []).map((row) => messageView(row, false));
    return { domain, count: messages.length, messages };
  }

  if (name === "bot_mail_get_message") {
    const input = parseBotInput(BOT_MAIL_TOOL_INPUT_SCHEMAS.bot_mail_get_message, rawInput);
    const { id, markRead = true } = input;
    const row = await env.DB.prepare(
      `SELECT id, direction, envelope_from, envelope_to, from_header, to_header,
        reply_to, subject, message_id, in_reply_to, references_header,
        text_body, html_body, raw_size, auth_results, read_at, created_at
        FROM bot_mail_messages WHERE id = ?`,
    ).bind(id).first<BotMailRow>();
    if (!row) throw new ApiError(404, "NOT_FOUND", "指定されたメールが見つかりません。");

    let readAt = row.read_at;
    if (markRead && readAt === null) {
      readAt = Date.now();
      await env.DB.prepare("UPDATE bot_mail_messages SET read_at = ? WHERE id = ? AND read_at IS NULL")
        .bind(readAt, id)
        .run();
    }
    return messageView({ ...row, read_at: readAt }, true);
  }

  if (name === "bot_mail_send_message") {
    const input = parseBotInput(BOT_MAIL_TOOL_INPUT_SCHEMAS.bot_mail_send_message, rawInput);
    if (!env.BOT_EMAIL) {
      throw new ApiError(503, "BOT_EMAIL_UNAVAILABLE", "Botメール送信バインディングが設定されていません。");
    }

    const fromEmail = input.from
      ? extractEmailAddress(input.from)
      : `${DEFAULT_BOT_MAIL_LOCAL_PART}@${domain}`;
    if (!isBotMailAddress(fromEmail, domain)) {
      throw new ApiError(422, "INVALID_FROM_ADDRESS", `差出人は @${domain} のアドレスを指定してください。`);
    }

    const toEmail = extractEmailAddress(input.to);
    if (!GENERAL_EMAIL_PATTERN.test(toEmail)) {
      throw new ApiError(422, "INVALID_TO_ADDRESS", "宛先メールアドレスの形式を確認してください。");
    }

    const replyTo = input.replyTo ? extractEmailAddress(input.replyTo) : undefined;
    if (replyTo && !GENERAL_EMAIL_PATTERN.test(replyTo)) {
      throw new ApiError(422, "INVALID_REPLY_TO", "Reply-To メールアドレスの形式を確認してください。");
    }

    const headers: Record<string, string> = {};
    if (input.inReplyTo) headers["In-Reply-To"] = input.inReplyTo;
    if (input.references) headers.References = input.references;

    const sendResult = await env.BOT_EMAIL.send({
      from: input.fromName ? { email: fromEmail, name: input.fromName } : fromEmail,
      to: toEmail,
      subject: input.subject,
      ...(replyTo ? { replyTo } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.html !== undefined ? { html: input.html } : {}),
    });

    const id = crypto.randomUUID();
    const createdAt = Date.now();
    const fromHeader = input.fromName ? `${input.fromName} <${fromEmail}>` : fromEmail;
    const messageId = sendResult && typeof sendResult.messageId === "string" ? sendResult.messageId : null;
    const textBody = input.text ?? null;
    const htmlBody = input.html ?? null;
    const rawSize = (textBody?.length ?? 0) + (htmlBody?.length ?? 0);

    await insertMessage(env.DB, {
      id, direction: "outbound", envelope_from: fromEmail, envelope_to: toEmail,
      from_header: fromHeader, to_header: toEmail, reply_to: replyTo ?? null,
      subject: input.subject, message_id: messageId,
      in_reply_to: input.inReplyTo ?? null,
      references_header: input.references ?? null,
      text_body: textBody, html_body: htmlBody, raw_size: rawSize,
      auth_results: null, read_at: createdAt, created_at: createdAt,
    });

    return {
      id,
      messageId,
      from: fromHeader,
      to: toEmail,
      subject: input.subject,
      createdAt,
    };
  }

  const input = parseBotInput(BOT_MAIL_TOOL_INPUT_SCHEMAS.bot_mail_delete_message, rawInput);
  const result = await env.DB.prepare("DELETE FROM bot_mail_messages WHERE id = ?")
    .bind(input.id)
    .run();
  return {
    id: input.id,
    deleted: (result.meta?.changes ?? 0) > 0,
  };
}
