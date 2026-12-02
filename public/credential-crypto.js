/** 浏览器和脚本共用的加密协议；加密不可用时拒绝提交，禁止明文回退。 */
export async function encryptCredentials(config, account, password) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("当前环境不支持安全加密，请使用 HTTPS 或 localhost 访问");
  }
  if (config.algorithm !== "RSA-OAEP-256+A256GCM" || typeof config.challenge !== "string" || config.expiresAt <= Date.now()) {
    throw new Error("登录公钥或挑战无效，请重新提交");
  }
  const plaintext = new TextEncoder().encode(JSON.stringify({ account, password }));
  if (plaintext.byteLength > 4096) throw new Error("账号或密码过长");
  const publicKey = await crypto.subtle.importKey("jwk", config.publicKey, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const label = new TextEncoder().encode(config.challenge);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: label }, key, plaintext);
  const encryptedKey = await crypto.subtle.encrypt({ name: "RSA-OAEP", label }, publicKey, await crypto.subtle.exportKey("raw", key));
  const base64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  return { algorithm: config.algorithm, challenge: config.challenge, encryptedKey: base64(encryptedKey), iv: base64(iv), ciphertext: base64(ciphertext) };
}
