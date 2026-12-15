const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function now(): number {
  return Date.now();
}

export function randomToken(bytes = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(value: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

export async function sha256Hex(value: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256Bytes(value: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = value instanceof Uint8Array ? new Uint8Array(value) : value;
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export async function hmacSha256(value: string, encodedKey: string, context: string): Promise<string> {
  const secret = fromBase64Url(encodedKey);
  if (secret.byteLength !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must contain 32 bytes.");
  const contextBytes = encoder.encode(context);
  const keyMaterial = new Uint8Array(contextBytes.byteLength + 1 + secret.byteLength);
  keyMaterial.set(contextBytes);
  keyMaterial[contextBytes.byteLength] = 0;
  keyMaterial.set(secret, contextBytes.byteLength + 1);
  const derived = await crypto.subtle.digest("SHA-256", keyMaterial);
  const key = await crypto.subtle.importKey(
    "raw",
    derived,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value))));
}

export async function timingSafeEqual(left: string, right: string): Promise<boolean> {
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(left)),
    crypto.subtle.digest("SHA-256", encoder.encode(right)),
  ]);
  const leftBytes = new Uint8Array(leftHash);
  const rightBytes = new Uint8Array(rightHash);
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return difference === 0;
}

async function encryptionKey(encoded: string): Promise<CryptoKey> {
  const bytes = fromBase64Url(encoded);
  if (bytes.byteLength !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must contain 32 bytes.");
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function contextualEncryptionKey(encoded: string, context: string): Promise<CryptoKey> {
  const bytes = fromBase64Url(encoded);
  if (bytes.byteLength !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must contain 32 bytes.");
  const keyMaterial = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({
    name: "HKDF",
    hash: "SHA-256",
    salt: encoder.encode("clip.arito/v3/contextual-encryption"),
    info: encoder.encode(context),
  }, keyMaterial, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const CONTEXTUAL_ENCRYPTION_VERSION = 1;
const AES_GCM_IV_BYTES = 12;

export async function encryptContextualBytes(
  value: ArrayBuffer | Uint8Array,
  encodedKey: string,
  context: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));
  const plaintext = value instanceof Uint8Array ? new Uint8Array(value) : value;
  const encrypted = await crypto.subtle.encrypt({
    name: "AES-GCM",
    iv,
    additionalData: encoder.encode(context),
  }, await contextualEncryptionKey(encodedKey, context), plaintext);
  const ciphertext = new Uint8Array(encrypted);
  const envelope = new Uint8Array(1 + iv.byteLength + ciphertext.byteLength);
  envelope[0] = CONTEXTUAL_ENCRYPTION_VERSION;
  envelope.set(iv, 1);
  envelope.set(ciphertext, 1 + iv.byteLength);
  return envelope;
}

export async function decryptContextualBytes(
  envelope: ArrayBuffer | Uint8Array,
  encodedKey: string,
  context: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = envelope instanceof Uint8Array ? envelope : new Uint8Array(envelope);
  if (bytes.byteLength <= 1 + AES_GCM_IV_BYTES || bytes[0] !== CONTEXTUAL_ENCRYPTION_VERSION) {
    throw new Error("Invalid contextual ciphertext.");
  }
  const iv = bytes.slice(1, 1 + AES_GCM_IV_BYTES);
  const ciphertext = bytes.slice(1 + AES_GCM_IV_BYTES);
  const decrypted = await crypto.subtle.decrypt({
    name: "AES-GCM",
    iv,
    additionalData: encoder.encode(context),
  }, await contextualEncryptionKey(encodedKey, context), ciphertext);
  return new Uint8Array(decrypted);
}

export async function encryptContextualText(value: string, encodedKey: string, context: string): Promise<string> {
  return base64Url(await encryptContextualBytes(encoder.encode(value), encodedKey, context));
}

export async function decryptContextualText(value: string, encodedKey: string, context: string): Promise<string> {
  return decoder.decode(await decryptContextualBytes(fromBase64Url(value), encodedKey, context));
}

export async function encryptSecret(value: string, encodedKey: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await encryptionKey(encodedKey),
    encoder.encode(value),
  );
  return `${base64Url(iv)}.${base64Url(new Uint8Array(encrypted))}`;
}

export async function decryptSecret(value: string, encodedKey: string): Promise<string> {
  const [ivValue, cipherValue, extra] = value.split(".");
  if (!ivValue || !cipherValue || extra !== undefined) throw new Error("Invalid encrypted secret.");
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(ivValue) },
    await encryptionKey(encodedKey),
    fromBase64Url(cipherValue),
  );
  return decoder.decode(decrypted);
}

export function encodeBase64UrlText(value: string): string {
  return base64Url(encoder.encode(value));
}

export function decodePem(pem: string): ArrayBuffer {
  const body = pem.replace(/-----BEGIN [^-]+-----|-----END [^-]+-----|\s+/gu, "");
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}
