import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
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
export const passkeyRegistrationSupportedAlgorithmIDs: COSEAlgorithmIdentifier[] = [-8, -7, -257];

const registrationSchema = z.object({
  id: base64Url,
  rawId: base64Url,
  type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["cross-platform", "platform"]).optional(),
  response: z.object({
    clientDataJSON: base64Url,
    attestationObject: base64Url,
    authenticatorData: base64Url.optional(),
    transports: z.array(transport).max(10).optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    publicKey: base64Url.optional(),
  }),
});

const authenticationSchema = z.object({
  id: base64Url,
  rawId: base64Url,
  type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["cross-platform", "platform"]).optional(),
  response: z.object({
    clientDataJSON: base64Url,
    authenticatorData: base64Url,
    signature: base64Url,
    userHandle: base64Url.optional(),
  }),
});

export function parseRegistrationResponse(input: unknown): RegistrationResponseJSON {
  const result = registrationSchema.safeParse(input);
  if (!result.success) throw new ApiError(422, "INVALID_PASSKEY_RESPONSE", "パスキーの応答を確認できませんでした。");
  return {
    id: result.data.id,
    rawId: result.data.rawId,
    type: "public-key",
    clientExtensionResults: {},
    ...(result.data.authenticatorAttachment ? { authenticatorAttachment: result.data.authenticatorAttachment } : {}),
    response: {
      clientDataJSON: result.data.response.clientDataJSON,
      attestationObject: result.data.response.attestationObject,
      ...(result.data.response.authenticatorData ? { authenticatorData: result.data.response.authenticatorData } : {}),
      ...(result.data.response.transports
        ? { transports: result.data.response.transports }
        : {}),
      ...(result.data.response.publicKeyAlgorithm !== undefined
        ? { publicKeyAlgorithm: result.data.response.publicKeyAlgorithm }
        : {}),
      ...(result.data.response.publicKey ? { publicKey: result.data.response.publicKey } : {}),
    },
  };
}

export function parseAuthenticationResponse(input: unknown): AuthenticationResponseJSON {
  const result = authenticationSchema.safeParse(input);
  if (!result.success) throw new ApiError(422, "INVALID_PASSKEY_RESPONSE", "パスキーの応答を確認できませんでした。");
  return {
    id: result.data.id,
    rawId: result.data.rawId,
    type: "public-key",
    clientExtensionResults: {},
    ...(result.data.authenticatorAttachment ? { authenticatorAttachment: result.data.authenticatorAttachment } : {}),
    response: {
      clientDataJSON: result.data.response.clientDataJSON,
      authenticatorData: result.data.response.authenticatorData,
      signature: result.data.response.signature,
      ...(result.data.response.userHandle ? { userHandle: result.data.response.userHandle } : {}),
    },
  };
}

export function storedTransports(json: string) {
  return z.array(transport).max(10).parse(JSON.parse(json));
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
      transports: storedTransports(input.passkey.transports_json),
    },
  });
}

export async function recordPasskeyUse(db: D1Database, credentialId: string, counter: number): Promise<void> {
  await db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?")
    .bind(counter, now(), credentialId).run();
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
