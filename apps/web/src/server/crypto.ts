import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { getEnv } from "./env";

/**
 * AES-256-GCM. Ciphertext format: `v1.<base64url(iv[12] || tag[16] || ciphertext)>`.
 * The version prefix lets us rotate the algorithm or key later. Optional `aad` binds a
 * ciphertext to a context (e.g. the integration id) so it cannot be moved to another row.
 */
const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function loadKey(key?: Buffer | string): Buffer {
  const buf = key === undefined ? Buffer.from(getEnv().ENCRYPTION_KEY, "base64") : Buffer.isBuffer(key) ? key : Buffer.from(key, "base64");
  if (buf.length !== 32) throw new Error("ENCRYPTION_KEY must be 32 bytes");
  return buf;
}

export function encrypt(plaintext: string, opts: { aad?: string; key?: Buffer | string } = {}): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", loadKey(opts.key), iv, { authTagLength: TAG_BYTES });
  if (opts.aad) cipher.setAAD(Buffer.from(opts.aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}.${Buffer.concat([iv, tag, ct]).toString("base64url")}`;
}

/** Throws if the ciphertext was modified, the key is wrong or the aad differs. */
export function decrypt(payload: string, opts: { aad?: string; key?: Buffer | string } = {}): string {
  const dot = payload.indexOf(".");
  const version = dot === -1 ? "" : payload.slice(0, dot);
  if (version !== VERSION) throw new Error(`Unsupported ciphertext version "${version}"`);
  const raw = Buffer.from(payload.slice(dot + 1), "base64url");
  if (raw.length < IV_BYTES + TAG_BYTES) throw new Error("Ciphertext is too short");
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ct = raw.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", loadKey(opts.key), iv, { authTagLength: TAG_BYTES });
  if (opts.aad) decipher.setAAD(Buffer.from(opts.aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

/** SHA-256 hex. Share tokens and invite tokens are stored only as this hash. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** 256 bits of randomness, URL safe. */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

const SCRYPT_KEYLEN = 64;

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, SCRYPT_KEYLEN, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** `scrypt$<salt>$<hash>` (base64url), 16-byte random salt, Node's default cost parameters. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt);
  return `scrypt$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

/** Constant-time compare. Malformed stored hashes verify as false. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, hashB64] = stored.split("$");
  if (scheme !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64url");
  if (expected.length !== SCRYPT_KEYLEN) return false;
  const actual = await scryptAsync(password, Buffer.from(saltB64, "base64url"));
  return timingSafeEqual(actual, expected);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
