import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  COSEAlgorithmIdentifier,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import type { Context } from "hono";
import type { AppEnv } from "../types";
import { now } from "./crypto";
import { ApiError, appAuthConfig } from "./http";

const base64Url = z.string().min(1).max(8192).regex(/^[A-Za-z0-9_-]+$/u);
const transport = z.enum(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"]);
const passkeyRegistrationSupportedAlgorithmIDs: COSEAlgorithmIdentifier[] = [-8, -7, -257];

const credential = z.object({
  id: base64Url,
  rawId: base64Url,
  type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["cross-platform", "platform"]).optional(),
});

const registrationSchema = credential.extend({
  response: z.object({
    clientDataJSON: base64Url,
    attestationObject: base64Url,
    authenticatorData: base64Url.optional(),
    transports: z.array(transport).max(10).optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    publicKey: base64Url.optional(),
  }),
});

const authenticationSchema = credential.extend({
  response: z.object({
    clientDataJSON: base64Url,
    authenticatorData: base64Url,
    signature: base64Url,
    userHandle: base64Url.optional(),
  }),
});

function parseCredential<T>(schema: z.ZodType<z.infer<typeof credential> & { response: T }>, input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError(422, "INVALID_PASSKEY_RESPONSE", "パスキーの応答を確認できませんでした。");
  const { id, rawId, type, authenticatorAttachment, response } = result.data;
  return { id, rawId, type, clientExtensionResults: {}, ...(authenticatorAttachment && { authenticatorAttachment }), response };
}

export function parseRegistrationResponse(input: unknown): RegistrationResponseJSON {
  return parseCredential(registrationSchema, input);
}

export function parseAuthenticationResponse(input: unknown): AuthenticationResponseJSON {
  return parseCredential(authenticationSchema, input);
}

const transports = z.array(transport).max(10);

export function authenticationOptions(c: Context<AppEnv>, passkeys: Pick<StoredPasskey, "credential_id" | "transports_json">[] = []) {
  return generateAuthenticationOptions({
    rpID: appAuthConfig(c).rpId,
    userVerification: "required",
    allowCredentials: passkeys.map(passkey => ({
      id: passkey.credential_id,
      transports: transports.parse(JSON.parse(passkey.transports_json)),
    })),
  });
}

export function registrationOptions(
  c: Context<AppEnv>, user: { webauthn_user_id: string; email: string }, displayName: string,
  existing: Pick<StoredPasskey, "credential_id">[] = [],
) {
  const config = appAuthConfig(c);
  return generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpId,
    userID: isoBase64URL.toBuffer(user.webauthn_user_id),
    userName: user.email,
    userDisplayName: displayName,
    supportedAlgorithmIDs: passkeyRegistrationSupportedAlgorithmIDs,
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: existing.map(passkey => ({ id: passkey.credential_id })),
  });
}

type StoredPasskey = {
  credential_id: string;
  public_key: ArrayBuffer;
  counter: number;
  transports_json: string;
};

export function verifyPasskeyAssertion(c: Context<AppEnv>, input: {
  response: AuthenticationResponseJSON;
  challenge: string;
  passkey: StoredPasskey;
}) {
  const config = appAuthConfig(c);
  return verifyAuthenticationResponse({
    response: input.response,
    expectedChallenge: input.challenge,
    expectedOrigin: config.origin,
    expectedRPID: config.rpId,
    requireUserVerification: true,
    credential: {
      id: input.passkey.credential_id,
      publicKey: new Uint8Array(input.passkey.public_key),
      counter: input.passkey.counter,
      transports: transports.parse(JSON.parse(input.passkey.transports_json)),
    },
  });
}

export function passkeyUseStatement(db: D1Database, credentialId: string, counter: number) {
  return db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?")
    .bind(counter, now(), credentialId);
}

export async function recordPasskeyUse(db: D1Database, credentialId: string, counter: number): Promise<void> {
  await passkeyUseStatement(db, credentialId, counter).run();
}

export function verifyPasskeyRegistration(c: Context<AppEnv>, response: RegistrationResponseJSON, challenge: string) {
  const config = appAuthConfig(c);
  return verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: config.origin,
    expectedRPID: config.rpId,
    requireUserVerification: true,
    supportedAlgorithmIDs: passkeyRegistrationSupportedAlgorithmIDs,
  });
}

type RegistrationInfo = NonNullable<Awaited<ReturnType<typeof verifyRegistrationResponse>>["registrationInfo"]>;

export function passkeyInsertStatement(db: D1Database, input: {
  registrationInfo: RegistrationInfo;
  userId: string;
  webauthnUserId: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  userAgent: string;
  addedWithEmailCode: boolean;
}): D1PreparedStatement {
  const { credential } = input.registrationInfo;
  return db.prepare(
    `INSERT INTO passkeys
      (credential_id, user_id, webauthn_user_id, public_key, counter, device_type, backed_up,
       transports_json, name, created_at, last_used_at, created_user_agent, added_with_email_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    credential.id, input.userId, input.webauthnUserId, Uint8Array.from(credential.publicKey).buffer,
    credential.counter, input.registrationInfo.credentialDeviceType,
    input.registrationInfo.credentialBackedUp ? 1 : 0, JSON.stringify(credential.transports ?? []),
    input.name, input.createdAt, input.lastUsedAt, input.userAgent, input.addedWithEmailCode ? 1 : 0,
  );
}
