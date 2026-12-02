import { randomUUID } from "node:crypto";

const TTL = 2 * 60 * 1000;
const MAX_PENDING = 2048;
export const LOGIN_ALGORITHM = "RSA-OAEP-256+A256GCM";

export class LoginCryptoError extends Error {}

/** 每次启动生成密钥；私钥不可导出，不落盘。挑战在解密前同步消费。 */
export class LoginCrypto {
  private pending = new Map<string, number>();
  private keys = crypto.subtle.generateKey(
    { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    false,
    ["encrypt", "decrypt"],
  );

  constructor(private now = () => Date.now()) {}

  async challenge() {
    const publicKey = await crypto.subtle.exportKey("jwk", (await this.keys).publicKey);
    const now = this.now();
    for (const [id, expiry] of this.pending) {
      if (expiry <= now) this.pending.delete(id);
    }
    if (this.pending.size >= MAX_PENDING) throw new LoginCryptoError("登录请求过多，请稍后重试");
    const challenge = randomUUID();
    const expiresAt = now + TTL;
    this.pending.set(challenge, expiresAt);
    return { algorithm: LOGIN_ALGORITHM, challenge, expiresAt, publicKey };
  }

  async decrypt(body: unknown): Promise<{ account: string; password: string }> {
    const invalid = () => new LoginCryptoError("登录加密数据无效或已过期，请重新提交");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid();
    const data = body as Record<string, unknown>;
    if ("account" in data || "password" in data || data.algorithm !== LOGIN_ALGORITHM || typeof data.challenge !== "string") throw invalid();
    const expiry = this.pending.get(data.challenge);
    this.pending.delete(data.challenge);
    if (!expiry || expiry <= this.now()) throw invalid();

    const decode = (value: unknown, min: number, max: number) => {
      if (typeof value !== "string" || value.length > Math.ceil(max / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw invalid();
      const bytes = Buffer.from(value, "base64");
      if (bytes.length < min || bytes.length > max) throw invalid();
      return bytes;
    };
    try {
      const wrappedKey = decode(data.encryptedKey, 256, 256);
      const iv = decode(data.iv, 12, 12);
      const ciphertext = decode(data.ciphertext, 17, 4112);
      const label = new TextEncoder().encode(data.challenge);
      const rawKey = await crypto.subtle.decrypt(
        { name: "RSA-OAEP", label }, (await this.keys).privateKey, wrappedKey,
      );
      if (rawKey.byteLength !== 32) throw invalid();
      const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
      const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: label }, key, ciphertext);
      const credentials = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
      if (typeof credentials?.account !== "string" || typeof credentials?.password !== "string" || !credentials.account.trim() || !credentials.password) throw invalid();
      return { account: credentials.account.trim(), password: credentials.password };
    } catch {
      // 不向调用方暴露底层解密错误或凭据。
      throw invalid();
    }
  }
}
