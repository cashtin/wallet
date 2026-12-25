// Encryption helpers around Node's own crypto (OpenSSL): scrypt, AES-256-GCM, HMAC-SHA-256, Ed25519. Nothing homemade.
import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scryptSync, sign, verify } from "node:crypto";

const SCRYPT = { N: 1 << 17, r: 8, p: 1 };
const MAXMEM = 256 * 1024 * 1024;

export type Kdf = { name: "scrypt"; n: number; r: number; p: number; salt: string };
export const newKdf = (): Kdf => ({ name: "scrypt", n: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: randomBytes(32).toString("hex") });
export const derive = (passphrase: string, k: Kdf) => scryptSync(passphrase, Buffer.from(k.salt, "hex"), 32, { N: k.n, r: k.r, p: k.p, maxmem: MAXMEM });

/** iv | ciphertext | tag, base64. `label` is authenticated, so a sealed value can't be moved to another place. */
export function seal(key: Buffer, label: string, data: string | Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(label));
  return Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()]).toString("base64");
}

/** Throws when the key, the label or a single bit is wrong. */
export function open(key: Buffer, label: string, sealed: string): Buffer {
  const b = Buffer.from(sealed, "base64");
  if (b.length < 28) throw new Error("sealed value is cut off");
  const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAAD(Buffer.from(label));
  d.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]);
}

export const mac = (key: Buffer, label: string, v: string) => createHmac("sha256", key).update(`${label}\n${v}`).digest("hex");

export function newOwnerKey(): { secret: string; pub: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { secret: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"), pub: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}
export const ownerSign = (secret: string, v: string) => sign(null, Buffer.from(v), createPrivateKey({ key: Buffer.from(secret, "base64"), type: "pkcs8", format: "der" })).toString("base64");
export function ownerSigned(pub: string, v: string, sig: string): boolean {
  try {
    return verify(null, Buffer.from(v), createPublicKey({ key: Buffer.from(pub, "base64"), type: "spki", format: "der" }), Buffer.from(sig, "base64"));
  } catch {
    return false;
  }
}
