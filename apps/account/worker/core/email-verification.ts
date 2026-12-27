import { SdJwtInstance, decodeJwt, splitSdJwt, type Hasher, type JwtPayload } from "@sd-jwt/core";
import { compactVerify, importJWK, type JWK } from "jose";
import { resolveTxt } from "node:dns/promises";
import { z } from "zod";
import { normalizeEmail } from "./crypto";
import { readBoundedJson } from "./bounded-json";

const tokenMaxBytes = 64 * 1024;
const metadataMaxBytes = 32 * 1024;
const maxJwksKeys = 16;
const maxVerificationCandidates = 5;
const jwksMaxBytes = 256 * 1024;
const fetchTimeoutMilliseconds = 5_000;
const maximumCredentialAgeSeconds = 5 * 60;
const clockSkewSeconds = 60;
const allowedAlgorithms = new Set(["EdDSA", "ES256", "ES384", "ES512", "RS256", "PS256"]);
const privateJwkMembers = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"] as const;

const issuerMetadataSchema = z.object({
  jwks_uri: z.url(),
  signing_alg_values_supported: z.array(z.string()).min(1),
});

const jwkSchema = z.object({
  kty: z.string().min(1),
  kid: z.string().optional(),
  alg: z.string().optional(),
  use: z.string().optional(),
  key_ops: z.array(z.string()).optional(),
}).passthrough();

const jwksSchema = z.object({
  keys: z.array(jwkSchema).min(1).max(maxJwksKeys),
});

const verifiedCredentialSchema = z.object({
  iss: z.string().min(1),
  iat: z.number().int(),
  exp: z.number().int().optional(),
  cnf: z.object({ jwk: jwkSchema }),
  email: z.email().max(254),
  email_verified: z.literal(true),
}).passthrough();

const keyBindingSchema = z.object({
  iat: z.number().int(),
  exp: z.number().int().optional(),
  aud: z.string().min(1),
  nonce: z.string().min(1),
  sd_hash: z.string().min(1),
}).passthrough();

export type EmailVerificationFailureCode =
  | "TOKEN_INVALID"
  | "ISSUER_INVALID"
  | "DNS_INVALID"
  | "METADATA_INVALID"
  | "KEY_INVALID"
  | "SIGNATURE_INVALID"
  | "CLAIMS_INVALID";

export class EmailVerificationError extends Error {
  constructor(public readonly code: EmailVerificationFailureCode, cause?: unknown) {
    super(code, cause === undefined ? undefined : { cause });
    this.name = "EmailVerificationError";
  }
}

export type VerifyEmailVerificationTokenInput = {
  token: string;
  submittedEmail: string;
  expectedNonce: string;
  expectedAudience: string;
};

export async function purgeExpiredEmailVerificationChallenges(
  database: D1Database,
  current = Date.now(),
): Promise<number> {
  const result = await database.prepare(
    "DELETE FROM email_verification_challenges WHERE expires_at <= ?",
  ).bind(current).run();
  return result.meta.changes;
}

type IssuerKey = z.infer<typeof jwkSchema>;

function fail(code: EmailVerificationFailureCode, cause?: unknown): never {
  if (cause instanceof EmailVerificationError) throw cause;
  throw new EmailVerificationError(code, cause);
}

function hostnameFromIdentifier(identifier: string): string {
  const value = identifier.trim();
  if (!value || value.length > 253 || value.includes("@")) fail("ISSUER_INVALID");
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`);
  } catch (error) {
    fail("ISSUER_INVALID", error);
  }
  if (url.protocol !== "https:"
    || url.username
    || url.password
    || url.port
    || (url.pathname !== "/" && url.pathname !== "")
    || url.search
    || url.hash) {
    fail("ISSUER_INVALID");
  }
  const hostname = url.hostname.toLowerCase();
  if (!hostname.includes(".")
    || hostname === "localhost"
    || hostname.endsWith(".localhost")
    || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(hostname)
    || hostname.includes(":")) {
    fail("ISSUER_INVALID");
  }
  return hostname;
}

function emailDomain(email: string): string {
  const separator = email.lastIndexOf("@");
  if (separator <= 0) fail("CLAIMS_INVALID");
  return hostnameFromIdentifier(email.slice(separator + 1));
}

function requireAllowedAlgorithm(value: unknown): string {
  if (typeof value !== "string" || !allowedAlgorithms.has(value)) fail("KEY_INVALID");
  return value;
}

function assertPublicVerificationJwk(key: IssuerKey, algorithm: string): void {
  if (key.kty === "oct" || privateJwkMembers.some((member) => member in key)) fail("KEY_INVALID");
  if (key.alg !== undefined && key.alg !== algorithm) fail("KEY_INVALID");
  if (key.use !== undefined && key.use !== "sig") fail("KEY_INVALID");
  if (key.key_ops !== undefined && !key.key_ops.includes("verify")) fail("KEY_INVALID");
}

export function parseIssuerKeys(value: unknown): IssuerKey[] {
  const result = jwksSchema.safeParse(value);
  if (!result.success) fail("KEY_INVALID", result.error);
  return result.data.keys;
}

export async function verifyCompactSignature(
  data: string,
  signature: string,
  algorithm: string,
  keys: readonly IssuerKey[],
  kid?: string,
): Promise<boolean> {
  const candidates = (kid === undefined ? keys : keys.filter((key) => key.kid === kid)).slice(0, maxVerificationCandidates);
  for (const key of candidates) {
    try {
      assertPublicVerificationJwk(key, algorithm);
      const imported = await importJWK(key as JWK, algorithm);
      await compactVerify(`${data}.${signature}`, imported, { algorithms: [algorithm] });
      return true;
    } catch {
    }
  }
  return false;
}

const hasher: Hasher = async (data, algorithm) => {
  if (algorithm !== "sha-256") fail("TOKEN_INVALID");
  const input = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
};

export function resolveIssuerJwksUrl(value: string, delegatedIssuer: string): URL {
  if (!/^https:\/\/[^\s@:/\\?#]+(?:[/?#]|$)/iu.test(value)) fail("METADATA_INVALID");
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    fail("METADATA_INVALID", error);
  }
  const hostname = url.hostname.replace(/\.$/u, "");
  const issuer = delegatedIssuer.toLowerCase().replace(/\.$/u, "");
  if (hostname.split(".").includes("") || issuer.split(".").includes("")) fail("METADATA_INVALID");
  if (hostname !== issuer && !hostname.endsWith(`.${issuer}`)) fail("METADATA_INVALID");
  hostnameFromIdentifier(hostname);
  url.hostname = hostname;
  return url;
}

async function readJsonResponse(response: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  if (!response.ok) fail("METADATA_INVALID");
  const contentType = response.headers.get("Content-Type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) fail("METADATA_INVALID");
  const declaredLength = response.headers.get("Content-Length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > limit) fail("METADATA_INVALID");
  }
  try { return await readBoundedJson(response, limit, signal); }
  catch (error) { fail("METADATA_INVALID", error); }
}

async function fetchJson(
  fetcher: typeof fetch,
  url: URL,
  limit: number,
): Promise<unknown> {
  let response: Response;
  const signal = AbortSignal.timeout(fetchTimeoutMilliseconds);
  try {
    response = await fetcher(url, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal,
    });
  } catch (error) {
    fail("METADATA_INVALID", error);
  }
  return readJsonResponse(response, limit, signal);
}

function assertFresh(iat: number, exp: number | undefined, current: number): void {
  if (iat > current + clockSkewSeconds
    || current - iat > maximumCredentialAgeSeconds + clockSkewSeconds
    || (exp !== undefined && (exp < iat || exp + clockSkewSeconds < current))) {
    fail("CLAIMS_INVALID");
  }
}

export async function verifyEmailVerificationToken(
  input: VerifyEmailVerificationTokenInput,
): Promise<{ email: string }> {
  if (!input.token || new TextEncoder().encode(input.token).byteLength > tokenMaxBytes) fail("TOKEN_INVALID");

  let unverifiedJwt: ReturnType<typeof decodeJwt>;
  let split: ReturnType<typeof splitSdJwt>;
  try {
    split = splitSdJwt(input.token);
    unverifiedJwt = decodeJwt(split.jwt);
  } catch (error) {
    fail("TOKEN_INVALID", error);
  }
  if (!split.kbJwt) fail("TOKEN_INVALID");
  if (unverifiedJwt.header.typ !== "evt+jwt") fail("TOKEN_INVALID");
  if ("kid" in unverifiedJwt.header
    && (typeof unverifiedJwt.header.kid !== "string" || !unverifiedJwt.header.kid)) {
    fail("TOKEN_INVALID");
  }
  const credentialAlgorithm = requireAllowedAlgorithm(unverifiedJwt.header.alg);
  const unverifiedIssuer = typeof unverifiedJwt.payload.iss === "string"
    ? hostnameFromIdentifier(unverifiedJwt.payload.iss)
    : fail("ISSUER_INVALID");

  const normalizedSubmittedEmail = normalizeEmail(input.submittedEmail);
  const domain = emailDomain(normalizedSubmittedEmail);
  let records: string[][];
  try {
    records = await resolveTxt(`_email-verification.${domain}`);
  } catch (error) {
    fail("DNS_INVALID", error);
  }
  if (records.length !== 1) fail("DNS_INVALID");
  const record = records[0]?.join("") ?? "";
  if (!record.startsWith("iss=")) fail("DNS_INVALID");
  const delegatedIssuer = hostnameFromIdentifier(record.slice(4));
  if (delegatedIssuer !== unverifiedIssuer) fail("DNS_INVALID");

  const metadataUrl = new URL(`https://${delegatedIssuer}/.well-known/email-verification`);
  const metadataResult = issuerMetadataSchema.safeParse(
    await fetchJson(fetch, metadataUrl, metadataMaxBytes),
  );
  if (!metadataResult.success) fail("METADATA_INVALID", metadataResult.error);
  if (!metadataResult.data.signing_alg_values_supported.includes(credentialAlgorithm)) fail("KEY_INVALID");
  const jwksUrl = resolveIssuerJwksUrl(metadataResult.data.jwks_uri, delegatedIssuer);
  const issuerKeys = parseIssuerKeys(await fetchJson(fetch, jwksUrl, jwksMaxBytes));
  const credentialKid = typeof unverifiedJwt.header.kid === "string" ? unverifiedJwt.header.kid : undefined;
  const verifier = async (data: string, signature: string) => verifyCompactSignature(
    data,
    signature,
    credentialAlgorithm,
    issuerKeys,
    credentialKid,
  );
  const kbVerifier = async (data: string, signature: string, payload: JwtPayload) => {
    const keyResult = jwkSchema.safeParse(payload.cnf?.jwk);
    if (!keyResult.success) return false;
    let header: Record<string, unknown>;
    try {
      header = decodeJwt(`${data}.${signature}`).header;
    } catch {
      return false;
    }
    const algorithm = requireAllowedAlgorithm(header.alg);
    return verifyCompactSignature(data, signature, algorithm, [keyResult.data]);
  };

  const current = Math.floor(Date.now() / 1_000);
  let result: Awaited<ReturnType<SdJwtInstance<Record<string, unknown>>["verify"]>>;
  try {
    const verifierInstance = new SdJwtInstance<Record<string, unknown>>({
      hasher,
      verifier,
      kbVerifier,
    });
    result = await verifierInstance.verify(input.token, {
      currentDate: current,
      skewSeconds: clockSkewSeconds,
      keyBindingNonce: input.expectedNonce,
      requiredClaimKeys: ["iss", "iat", "cnf", "email", "email_verified"],
    });
  } catch (error) {
    fail("SIGNATURE_INVALID", error);
  }
  if (!result.kb) fail("CLAIMS_INVALID");

  const credential = verifiedCredentialSchema.safeParse(result.payload);
  const keyBinding = keyBindingSchema.safeParse(result.kb.payload);
  if (!credential.success || !keyBinding.success) fail("CLAIMS_INVALID");
  if (result.header?.typ !== "evt+jwt"
    || result.header.alg !== credentialAlgorithm
    || hostnameFromIdentifier(credential.data.iss) !== delegatedIssuer
    || normalizeEmail(credential.data.email) !== normalizedSubmittedEmail
    || keyBinding.data.aud !== new URL(input.expectedAudience).origin
    || keyBinding.data.nonce !== input.expectedNonce
    || result.kb.header.typ !== "kb+jwt") {
    fail("CLAIMS_INVALID");
  }
  requireAllowedAlgorithm(result.kb.header.alg);
  assertFresh(credential.data.iat, credential.data.exp, current);
  assertFresh(keyBinding.data.iat, keyBinding.data.exp, current);
  return { email: normalizedSubmittedEmail };
}
