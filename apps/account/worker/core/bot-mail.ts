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
  { title: string; description: (domain: string) => string; readOnly: boolean; destructive: boolean }
> = {
  bot_mail_list_messages: {
    title: "Botメール一覧を取得",
    description: (domain) => `${domain} で送受信したメールの一覧を新しい順で取得します。`,
    readOnly: true,
    destructive: false,
  },
  bot_mail_get_message: {
    title: "Botメール本文を取得",
    description: (domain) => `指定したIDの ${domain} メールのヘッダーと本文を取得します。`,
    readOnly: true,
    destructive: false,
  },
  bot_mail_send_message: {
    title: "Botメールを送信",
    description: (domain) => `${domain} の任意のアドレスから指定宛先へメールを送信し、送信履歴を保存します。`,
    readOnly: false,
    destructive: false,
  },
  bot_mail_delete_message: {
    title: "Botメールを削除",
    description: (domain) => `指定したIDの ${domain} メールを保存領域から削除します。`,
    readOnly: false,
    destructive: false,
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
  const fromHeader = headerValue("from") ?? envelopeFrom;
  const toHeader = headerValue("to") ?? envelopeTo;
  const replyTo = headerValue("reply-to");
  const subject = headerValue("subject") ?? "(件名なし)";
  const messageId = headerValue("message-id");
  const inReplyTo = headerValue("in-reply-to");
  const referencesHeader = headerValue("references");

  await env.DB.prepare(
    `INSERT INTO bot_mail_messages (
      id, direction, envelope_from, envelope_to, from_header, to_header,
      reply_to, subject, message_id, in_reply_to, references_header,
      text_body, html_body, raw_size, read_at, created_at
    ) VALUES (?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).bind(
    id,
    envelopeFrom,
    envelopeTo,
    fromHeader,
    toHeader,
    replyTo,
    subject,
    messageId,
    inReplyTo,
    referencesHeader,
    clampString(textBody, MAX_TEXT_BODY_CHARS),
    clampString(htmlBody, MAX_HTML_BODY_CHARS),
    message.rawSize,
    createdAt,
  ).run();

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
  read_at: number | null;
  created_at: number;
};

function makeSnippet(textBody: string | null, htmlBody: string | null): string {
  const source = textBody ?? (htmlBody ? htmlBody.replaceAll(/<[^>]+>/gu, " ") : "");
  const collapsed = source.replaceAll(/\s+/gu, " ").trim();
  return collapsed.length <= 160 ? collapsed : `${collapsed.slice(0, 160)}...`;
}

export async function executeBotMailTool(
  env: Bindings,
  userId: string,
  name: BotMailToolName,
  rawInput: unknown,
): Promise<unknown> {
  const domain = getOwnedBotMailDomain(env, userId);
  if (domain === null) {
    throw new ApiError(403, "FORBIDDEN", "このツールは利用できません。");
  }

  if (name === "bot_mail_list_messages") {
    const parsed = BOT_MAIL_TOOL_INPUT_SCHEMAS.bot_mail_list_messages.safeParse(rawInput);
    if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
    const { direction = "all", to, from, unreadOnly = false, limit = 20, beforeCreatedAt } = parsed.data;

    const conditions: string[] = [];
    const params: unknown[] = [];
    if (direction !== "all") {
      conditions.push("direction = ?");
      params.push(direction);
    }
    if (to) {
      conditions.push("envelope_to LIKE ?");
      params.push(`%${to.toLowerCase()}%`);
    }
    if (from) {
      conditions.push("(envelope_from LIKE ? OR LOWER(from_header) LIKE ?)");
      params.push(`%${from.toLowerCase()}%`, `%${from.toLowerCase()}%`);
    }
    if (unreadOnly) {
      conditions.push("read_at IS NULL");
    }
    if (beforeCreatedAt !== undefined) {
      conditions.push("created_at < ?");
      params.push(beforeCreatedAt);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT id, direction, envelope_from, envelope_to, from_header, to_header,
      subject, message_id, in_reply_to, text_body, html_body, raw_size, read_at, created_at
      FROM bot_mail_messages
      ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT ?`;
    const rows = await env.DB.prepare(sql).bind(...params, limit).all<BotMailRow>();
    const messages = (rows.results ?? []).map((row) => ({
      id: row.id,
      direction: row.direction,
      from: row.from_header,
      envelopeFrom: row.envelope_from,
      to: row.to_header,
      envelopeTo: row.envelope_to,
      subject: row.subject,
      snippet: makeSnippet(row.text_body, row.html_body),
      messageId: row.message_id,
      inReplyTo: row.in_reply_to,
      rawSize: row.raw_size,
      readAt: row.read_at,
      createdAt: row.created_at,
    }));
    return {
      domain,
      count: messages.length,
      messages,
    };
  }

  if (name === "bot_mail_get_message") {
    const parsed = BOT_MAIL_TOOL_INPUT_SCHEMAS.bot_mail_get_message.safeParse(rawInput);
    if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
    const { id, markRead = true } = parsed.data;
    const row = await env.DB.prepare(
      `SELECT id, direction, envelope_from, envelope_to, from_header, to_header,
        reply_to, subject, message_id, in_reply_to, references_header,
        text_body, html_body, raw_size, read_at, created_at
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
    return {
      id: row.id,
      direction: row.direction,
      from: row.from_header,
      envelopeFrom: row.envelope_from,
      to: row.to_header,
      envelopeTo: row.envelope_to,
      replyTo: row.reply_to,
      subject: row.subject,
      messageId: row.message_id,
      inReplyTo: row.in_reply_to,
      references: row.references_header,
      textBody: row.text_body,
      htmlBody: row.html_body,
      rawSize: row.raw_size,
      readAt,
      createdAt: row.created_at,
    };
  }

  if (name === "bot_mail_send_message") {
    const parsed = BOT_MAIL_TOOL_INPUT_SCHEMAS.bot_mail_send_message.safeParse(rawInput);
    if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
    if (!env.BOT_EMAIL) {
      throw new ApiError(503, "BOT_EMAIL_UNAVAILABLE", "Botメール送信バインディングが設定されていません。");
    }

    const fromEmail = parsed.data.from
      ? extractEmailAddress(parsed.data.from)
      : `${DEFAULT_BOT_MAIL_LOCAL_PART}@${domain}`;
    if (!isBotMailAddress(fromEmail, domain)) {
      throw new ApiError(422, "INVALID_FROM_ADDRESS", `差出人は @${domain} のアドレスを指定してください。`);
    }

    const toEmail = extractEmailAddress(parsed.data.to);
    if (!GENERAL_EMAIL_PATTERN.test(toEmail)) {
      throw new ApiError(422, "INVALID_TO_ADDRESS", "宛先メールアドレスの形式を確認してください。");
    }

    const replyTo = parsed.data.replyTo ? extractEmailAddress(parsed.data.replyTo) : undefined;
    if (replyTo && !GENERAL_EMAIL_PATTERN.test(replyTo)) {
      throw new ApiError(422, "INVALID_REPLY_TO", "Reply-To メールアドレスの形式を確認してください。");
    }

    const headers: Record<string, string> = {};
    if (parsed.data.inReplyTo) headers["In-Reply-To"] = parsed.data.inReplyTo;
    if (parsed.data.references) headers.References = parsed.data.references;

    const sendResult = await env.BOT_EMAIL.send({
      from: parsed.data.fromName ? { email: fromEmail, name: parsed.data.fromName } : fromEmail,
      to: toEmail,
      subject: parsed.data.subject,
      ...(replyTo ? { replyTo } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(parsed.data.text !== undefined ? { text: parsed.data.text } : {}),
      ...(parsed.data.html !== undefined ? { html: parsed.data.html } : {}),
    });

    const id = crypto.randomUUID();
    const createdAt = Date.now();
    const fromHeader = parsed.data.fromName ? `${parsed.data.fromName} <${fromEmail}>` : fromEmail;
    const messageId = sendResult && typeof sendResult.messageId === "string" ? sendResult.messageId : null;
    const textBody = parsed.data.text ?? null;
    const htmlBody = parsed.data.html ?? null;
    const rawSize = (textBody?.length ?? 0) + (htmlBody?.length ?? 0);

    await env.DB.prepare(
      `INSERT INTO bot_mail_messages (
        id, direction, envelope_from, envelope_to, from_header, to_header,
        reply_to, subject, message_id, in_reply_to, references_header,
        text_body, html_body, raw_size, read_at, created_at
      ) VALUES (?, 'outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      fromEmail,
      toEmail,
      fromHeader,
      toEmail,
      replyTo ?? null,
      parsed.data.subject,
      messageId,
      parsed.data.inReplyTo ?? null,
      parsed.data.references ?? null,
      clampString(textBody, MAX_TEXT_BODY_CHARS),
      clampString(htmlBody, MAX_HTML_BODY_CHARS),
      rawSize,
      createdAt,
      createdAt,
    ).run();

    return {
      id,
      messageId,
      from: fromHeader,
      to: toEmail,
      subject: parsed.data.subject,
      createdAt,
    };
  }

  const parsed = BOT_MAIL_TOOL_INPUT_SCHEMAS.bot_mail_delete_message.safeParse(rawInput);
  if (!parsed.success) throw new ApiError(422, "VALIDATION_ERROR", "入力内容を確認してください。");
  const result = await env.DB.prepare("DELETE FROM bot_mail_messages WHERE id = ?")
    .bind(parsed.data.id)
    .run();
  return {
    id: parsed.data.id,
    deleted: (result.meta?.changes ?? 0) > 0,
  };
}
