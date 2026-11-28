import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM, in the format the shared database expects (see migrations/0003):
//   messages: body_encrypted + encryption_iv + encryption_tag + encryption_key_id
//   users.bio_encrypted: 12-byte IV || ciphertext || 16-byte tag, key id in bio_key_id
// The associated data ties each ciphertext to its row, so it can't be copied to another one.

const IV_BYTES = 12;
const TAG_BYTES = 16;

export type KeyRing = { currentId: number; keys: Map<number, Buffer> };

/**
 * Reads keys from "1:<base64 key>,2:<base64 key>" (32-byte keys, base64 or base64url,
 * the same keys the chat service uses). New data is encrypted with currentId; older keys
 * stay in the list so old rows can still be read.
 */
export function loadKeyRing(list: string, currentId: number): KeyRing {
  const keys = new Map<number, Buffer>();
  for (const entry of list.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [id, b64] = entry.split(":");
    const key = Buffer.from((b64 ?? "").replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (!/^\d+$/.test(id ?? "") || key.length !== 32) throw new Error(`ENCRYPTION_KEYS: entry "${id}" must be <id>:<32-byte base64 key>`);
    keys.set(Number(id), key);
  }
  if (!keys.has(currentId)) throw new Error(`ENCRYPTION_KEY_ID ${currentId} is not in ENCRYPTION_KEYS`);
  return { currentId, keys };
}

export const messageAad = (roomId: string, messageId: string) => Buffer.from(`see:message:${roomId}:${messageId}`);
export const bioAad = (userId: string) => Buffer.from(`see:bio:${userId}`);

export function encrypt(ring: KeyRing, plaintext: string, aad: Buffer) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", ring.keys.get(ring.currentId)!, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { body, iv, tag: cipher.getAuthTag(), keyId: ring.currentId };
}

/** Returns null when the row can't be decrypted (unknown key, or the data or AAD don't match). */
export function decrypt(ring: KeyRing, row: { body: Buffer; iv: Buffer; tag: Buffer; keyId: number | null }, aad: Buffer): string | null {
  const key = ring.keys.get(row.keyId ?? ring.currentId);
  if (!key || row.iv?.length !== IV_BYTES || row.tag?.length !== TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, row.iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(row.tag);
    return Buffer.concat([decipher.update(row.body), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** One BYTEA value: IV || ciphertext || tag (used for users.bio_encrypted). */
export function encryptPacked(ring: KeyRing, plaintext: string, aad: Buffer) {
  const e = encrypt(ring, plaintext, aad);
  return { packed: Buffer.concat([e.iv, e.body, e.tag]), keyId: e.keyId };
}

export function decryptPacked(ring: KeyRing, packed: Buffer | null, keyId: number | null, aad: Buffer): string | null {
  if (!packed || packed.length < IV_BYTES + TAG_BYTES) return null;
  return decrypt(ring, {
    iv: packed.subarray(0, IV_BYTES),
    body: packed.subarray(IV_BYTES, packed.length - TAG_BYTES),
    tag: packed.subarray(packed.length - TAG_BYTES),
    keyId,
  }, aad);
}
