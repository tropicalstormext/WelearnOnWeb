import { expect, test } from "bun:test";
import { LoginCrypto, LoginCryptoError } from "./login-crypto";
import { encryptCredentials } from "../../public/credential-crypto.js";

test("Unicode、长密码、随机密文与防重放", async () => {
  const server = new LoginCrypto();
  const challenge = await server.challenge();
  const account = "测试账号";
  const password = "密🔑码".repeat(100);
  const first = await encryptCredentials(challenge, account, password);
  const second = await encryptCredentials(challenge, account, password);
  expect(first.ciphertext).not.toBe(second.ciphertext);
  expect(JSON.stringify(first)).not.toContain(account);
  expect(JSON.stringify(first)).not.toContain(password);
  expect(challenge.publicKey.d).toBeUndefined();
  expect(await server.decrypt(first)).toEqual({ account, password });
  await expect(server.decrypt(second)).rejects.toBeInstanceOf(LoginCryptoError);
});

test("拒绝过期、重启前密文、跨挑战替换", async () => {
  let now = Date.now();
  const server = new LoginCrypto(() => now);
  const challenge = await server.challenge();
  const encrypted = await encryptCredentials(challenge, "demo", "demo");
  await expect(new LoginCrypto().decrypt(encrypted)).rejects.toBeInstanceOf(LoginCryptoError);
  const another = await server.challenge();
  await expect(server.decrypt({ ...encrypted, challenge: another.challenge })).rejects.toBeInstanceOf(LoginCryptoError);
  now += 120_000;
  await expect(server.decrypt(encrypted)).rejects.toBeInstanceOf(LoginCryptoError);
});

test("拒绝篡改、截断、超长和非法格式，失败后挑战不可复用", async () => {
  const server = new LoginCrypto();
  for (const field of ["encryptedKey", "iv", "ciphertext"] as const) {
    for (const value of ["invalid!", "", "A".repeat(10_000)]) {
      const challenge = await server.challenge();
      const encrypted = await encryptCredentials(challenge, "demo", "demo");
      await expect(server.decrypt({ ...encrypted, [field]: value })).rejects.toBeInstanceOf(LoginCryptoError);
      await expect(server.decrypt(encrypted)).rejects.toBeInstanceOf(LoginCryptoError);
    }
    const challenge = await server.challenge();
    const encrypted = await encryptCredentials(challenge, "demo", "demo");
    const bytes = Buffer.from(encrypted[field], "base64");
    bytes[0] ^= 1;
    await expect(server.decrypt({ ...encrypted, [field]: bytes.toString("base64") })).rejects.toBeInstanceOf(LoginCryptoError);
  }
});

test("拒绝明文、非法凭据和混合明密文", async () => {
  const server = new LoginCrypto();
  for (const body of [null, [], {}, { account: 1, password: [] }, { account: "demo", password: "demo" }]) {
    await expect(server.decrypt(body)).rejects.toBeInstanceOf(LoginCryptoError);
  }
  const challenge = await server.challenge();
  const encrypted = await encryptCredentials(challenge, "demo", "demo");
  await expect(server.decrypt({ ...encrypted, password: "demo" })).rejects.toBeInstanceOf(LoginCryptoError);
  const blank = await server.challenge();
  await expect(server.decrypt(await encryptCredentials(blank, " ", "demo"))).rejects.toBeInstanceOf(LoginCryptoError);
});

test("并发重放只能成功一次", async () => {
  const server = new LoginCrypto();
  const encrypted = await encryptCredentials(await server.challenge(), "demo", "demo");
  const results = await Promise.allSettled([server.decrypt(encrypted), server.decrypt(encrypted)]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
});
