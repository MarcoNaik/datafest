import {
  normalizeCurrencyCode,
  normalizeGoalName,
  parseIpv4,
  parseIpv6,
  unwrapMappedIpv4,
} from "@datafest/core";

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type HttpError = Error & {
  status: number;
  code: string;
};

export function createHttpError(message: string, status = 400, code = "bad_request"): HttpError {
  return Object.assign(new Error(message), { status, code });
}

export function requireCurrencyCode(raw: string | undefined | null, fallback?: string): string {
  if (raw && raw.trim()) {
    const normalized = normalizeCurrencyCode(raw);
    if (normalized) return normalized;
    if (!fallback) {
      throw createHttpError(`Invalid currency "${raw}".`, 400, "invalid_currency");
    }
  }
  if (fallback) {
    const fb = normalizeCurrencyCode(fallback);
    if (fb) return fb;
  }
  throw createHttpError("Invalid currency code.", 400, "invalid_currency");
}

export function requireGoalName(raw: unknown): string {
  const normalized = normalizeGoalName(raw);
  if (!normalized) {
    throw createHttpError("Invalid goal name.", 400, "invalid_goal_name");
  }
  return normalized;
}

export type EncryptionKeyRing = {
  primaryKid: string;
  keys: Map<string, Uint8Array>;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error("Invalid hex encoding.");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.trim();
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(b64u: string): Uint8Array {
  const normalized = b64u.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return base64ToBytes(normalized + "=".repeat(padLen));
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const av = i < a.length ? a[i]! : 0;
    const bv = i < b.length ? b[i]! : 0;
    diff |= av ^ bv;
  }
  return diff === 0;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  return timingSafeEqualBytes(encoder.encode(a), encoder.encode(b));
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

export function randomHex(byteLength: number): string {
  return bytesToHex(randomBytes(byteLength));
}

export function randomBase64Url(byteLength: number): string {
  return bytesToBase64Url(randomBytes(byteLength));
}

export function randomUuid(): string {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export async function sha256Bytes(input: string | Uint8Array): Promise<Uint8Array> {
  const bytes = typeof input === "string" ? encoder.encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(input));
}

export async function sha256Base64Url(input: string | Uint8Array): Promise<string> {
  return bytesToBase64Url(await sha256Bytes(input));
}

export async function hmacSha256Bytes(
  secret: string | Uint8Array,
  message: string | Uint8Array,
): Promise<Uint8Array> {
  const keyBytes = typeof secret === "string" ? encoder.encode(secret) : secret;
  const msgBytes = typeof message === "string" ? encoder.encode(message) : message;
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, toArrayBuffer(msgBytes));
  return new Uint8Array(sig);
}

export async function hmacSha256Hex(
  secret: string | Uint8Array,
  message: string | Uint8Array,
): Promise<string> {
  return bytesToHex(await hmacSha256Bytes(secret, message));
}

export async function hmacSha256Base64(
  secret: string | Uint8Array,
  message: string | Uint8Array,
): Promise<string> {
  return bytesToBase64(await hmacSha256Bytes(secret, message));
}

function decodeKeyMaterial(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return hexToBytes(trimmed);
  }
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && (trimmed.length === 43 || trimmed.length === 44)) {
    try {
      const decoded = base64ToBytes(trimmed);
      if (decoded.length === 32) return decoded;
    } catch {
    }
  }
  if (/^[A-Za-z0-9_-]+={0,2}$/.test(trimmed) && (trimmed.length === 43 || trimmed.length === 44)) {
    try {
      const decoded = base64UrlToBytes(trimmed);
      if (decoded.length === 32) return decoded;
    } catch {
    }
  }
  const utf8 = encoder.encode(trimmed);
  if (utf8.length === 32) {
    return utf8;
  }
  throw createHttpError(
    "Encryption key must decode to exact 32 bytes (256 bits).",
    500,
    "encryption_config_error",
  );
}

export function parseEncryptionKeyRing(rawInput: string | undefined): EncryptionKeyRing {
  if (!rawInput || rawInput.trim().length === 0) {
    throw createHttpError(
      "DATAFEST_ENCRYPTION_KEYS is not configured.",
      500,
      "encryption_config_error",
    );
  }
  const trimmed = rawInput.trim();
  const keys = new Map<string, Uint8Array>();
  let primaryKid = "";

  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw createHttpError(
        "DATAFEST_ENCRYPTION_KEYS JSON is invalid.",
        500,
        "encryption_config_error",
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw createHttpError(
        "DATAFEST_ENCRYPTION_KEYS JSON must be an object.",
        500,
        "encryption_config_error",
      );
    }
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length === 0) {
      throw createHttpError(
        "DATAFEST_ENCRYPTION_KEYS JSON must contain at least one key.",
        500,
        "encryption_config_error",
      );
    }
    for (const [kid, val] of entries) {
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(kid) || typeof val !== "string") {
        throw createHttpError(
          `Invalid encryption key entry for kid "${kid}".`,
          500,
          "encryption_config_error",
        );
      }
      if (!primaryKid) primaryKid = kid;
      keys.set(kid, decodeKeyMaterial(val));
    }
    return { primaryKid, keys };
  }

  if (trimmed.includes("=")) {
    const parts = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) {
      throw createHttpError(
        "DATAFEST_ENCRYPTION_KEYS must contain at least one key.",
        500,
        "encryption_config_error",
      );
    }
    for (const part of parts) {
      const eqIdx = part.indexOf("=");
      if (eqIdx <= 0) {
        throw createHttpError(
          "Invalid DATAFEST_ENCRYPTION_KEYS entry format.",
          500,
          "encryption_config_error",
        );
      }
      const kid = part.slice(0, eqIdx).trim();
      const mat = part.slice(eqIdx + 1).trim();
      if (!/^[a-zA-Z0-9_-]{1,32}$/.test(kid)) {
        throw createHttpError(`Invalid encryption kid "${kid}".`, 500, "encryption_config_error");
      }
      if (keys.has(kid)) {
        throw createHttpError(`Duplicate encryption kid "${kid}".`, 500, "encryption_config_error");
      }
      if (!primaryKid) primaryKid = kid;
      keys.set(kid, decodeKeyMaterial(mat));
    }
    return { primaryKid, keys };
  }

  const singleKey = decodeKeyMaterial(trimmed);
  keys.set("k1", singleKey);
  return { primaryKid: "k1", keys };
}

export function integrationAad(websiteId: string, provider: string): string {
  return `${websiteId}:${provider}`;
}

export function alertWebhookAad(websiteId: string, alertId: string): string {
  return `${websiteId}:alert:${alertId}`;
}

export async function encryptSecretWithAad(
  plaintext: string,
  aad: string,
  ring: EncryptionKeyRing,
  kid?: string,
): Promise<string> {
  const targetKid = kid ?? ring.primaryKid;
  const rawKey = ring.keys.get(targetKid);
  if (!rawKey) {
    throw createHttpError(
      `Unknown encryption key id "${targetKid}".`,
      500,
      "encryption_config_error",
    );
  }
  const iv = randomBytes(12);
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(rawKey),
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(encoder.encode(aad)),
      tagLength: 128,
    },
    key,
    toArrayBuffer(encoder.encode(plaintext)),
  );
  const combined = new Uint8Array(encrypted);
  const tagOffset = combined.length - 16;
  const ct = combined.subarray(0, tagOffset);
  const tag = combined.subarray(tagOffset);
  return `v1:${targetKid}:${bytesToBase64Url(iv)}:${bytesToBase64Url(tag)}:${bytesToBase64Url(ct)}`;
}

export async function decryptSecretWithAad(
  envelope: string,
  aad: string,
  ring: EncryptionKeyRing,
): Promise<string> {
  const parts = envelope.split(":");
  if (parts.length !== 5 || parts[0] !== "v1") {
    throw createHttpError("Invalid encrypted envelope format.", 500, "encryption_decrypt_error");
  }
  const [, kid, ivB64u, tagB64u, ctB64u] = parts;
  const rawKey = ring.keys.get(kid!);
  if (!rawKey) {
    throw createHttpError(
      `Missing decryption key for kid "${kid}".`,
      500,
      "encryption_decrypt_error",
    );
  }
  let iv: Uint8Array;
  let tag: Uint8Array;
  let ct: Uint8Array;
  try {
    iv = base64UrlToBytes(ivB64u!);
    tag = base64UrlToBytes(tagB64u!);
    ct = base64UrlToBytes(ctB64u!);
  } catch {
    throw createHttpError("Malformed ciphertext payload.", 500, "encryption_decrypt_error");
  }
  if (iv.length !== 12 || tag.length !== 16) {
    throw createHttpError("Invalid AES-GCM IV or tag length.", 500, "encryption_decrypt_error");
  }
  const combined = new Uint8Array(ct.length + tag.length);
  combined.set(ct, 0);
  combined.set(tag, ct.length);

  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(rawKey),
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(encoder.encode(aad)),
        tagLength: 128,
      },
      key,
      toArrayBuffer(combined),
    );
    return decoder.decode(plain);
  } catch {
    throw createHttpError(
      "Failed to authenticate or decrypt secret envelope.",
      500,
      "encryption_decrypt_error",
    );
  }
}

export async function rotateEncryptedSecret(
  envelope: string,
  aad: string,
  ring: EncryptionKeyRing,
  targetKid?: string,
): Promise<string> {
  const plaintext = await decryptSecretWithAad(envelope, aad, ring);
  return encryptSecretWithAad(plaintext, aad, ring, targetKid ?? ring.primaryKid);
}

const DEFAULT_PBKDF2_ITERATIONS = 100_000;

export async function hashPbkdf2Password(
  password: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<string> {
  const salt = randomBytes(16);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(encoder.encode(password)),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    256,
  );
  return `pbkdf2_sha256$${iterations}$${bytesToBase64Url(salt)}$${bytesToBase64Url(new Uint8Array(derived))}`;
}

export async function verifyPbkdf2Password(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") {
    return false;
  }
  const iterations = Number.parseInt(parts[1]!, 10);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 5_000_000) {
    return false;
  }
  let salt: Uint8Array;
  let expected: Uint8Array;
  try {
    salt = base64UrlToBytes(parts[2]!);
    expected = base64UrlToBytes(parts[3]!);
  } catch {
    return false;
  }
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(encoder.encode(password)),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    expected.length * 8,
  );
  return timingSafeEqualBytes(new Uint8Array(derived), expected);
}

export function createPbkdf2PasswordHasher(iterations = DEFAULT_PBKDF2_ITERATIONS) {
  return {
    hash(password: string): Promise<string> {
      return hashPbkdf2Password(password, iterations);
    },
    verify(password: string, storedHash: string): Promise<boolean> {
      return verifyPbkdf2Password(password, storedHash);
    },
  };
}

function parsePemPkcs8PrivateKey(pem: string): Uint8Array {
  const normalized = pem.replace(/\\n/g, "\n").trim();
  const match = /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/.exec(normalized);
  if (!match || !match[1]) {
    throw createHttpError(
      "Service account private key must be PKCS#8 PEM format.",
      400,
      "invalid_private_key",
    );
  }
  const body = match[1].replace(/\s+/g, "");
  return base64ToBytes(body);
}

export async function signRs256Jwt(
  payload: Record<string, unknown>,
  pkcs8PrivateKeyPem: string,
  keyId?: string,
): Promise<string> {
  const derBytes = parsePemPkcs8PrivateKey(pkcs8PrivateKeyPem);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(derBytes),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const header: Record<string, unknown> = { alg: "RS256", typ: "JWT" };
  if (keyId) header.kid = keyId;
  const headerPart = bytesToBase64Url(encoder.encode(JSON.stringify(header)));
  const payloadPart = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerPart}.${payloadPart}`;
  const sig = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    toArrayBuffer(encoder.encode(signingInput)),
  );
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

export async function digestApiToken(token: string): Promise<string> {
  return sha256Hex(token);
}

export function maskApiToken(token: string): string {
  if (token.length <= 12) return `${token.slice(0, 4)}...`;
  return `${token.slice(0, 10)}...${token.slice(-4)}`;
}

function isBlockedIpv4Number(num: number): boolean {
  const a = (num >>> 24) & 0xff;
  const b = (num >>> 16) & 0xff;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

export function isPrivateOrReservedHost(hostname: string): boolean {
  const lower = hostname
    .trim()
    .split("%")[0]!
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    !lower ||
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  const v4 = parseIpv4(lower);
  if (v4 !== null) {
    return isBlockedIpv4Number(v4);
  }
  if (/^(?:\d+|0x[0-9a-f]+|0[0-7]+)(?:\.(?:\d+|0x[0-9a-f]+|0[0-7]+)){0,3}$/i.test(lower)) {
    return true;
  }
  if (lower.includes(":")) {
    const v6 = parseIpv6(lower);
    if (v6 === null || v6 === 0n || v6 === 1n) {
      return true;
    }
    if ((v6 >> 32n) === 0xffffn || (v6 >> 96n) === 0n) {
      return true;
    }
    const unwrapped = unwrapMappedIpv4(lower);
    const mappedV4 = parseIpv4(unwrapped);
    if (mappedV4 !== null) {
      return isBlockedIpv4Number(mappedV4);
    }
    const firstByte = Number((v6 >> 120n) & 0xffn);
    const firstTenBits = Number((v6 >> 118n) & 0x3ffn);
    if ((firstByte & 0xfe) === 0xfc || firstTenBits === 0x3fa || firstByte === 0xff) {
      return true;
    }
  }
  return false;
}
