export type LoginChallenge = {
  algorithm: string;
  challenge: string;
  expiresAt: number;
  publicKey: JsonWebKey;
};
export function encryptCredentials(config: LoginChallenge, account: string, password: string): Promise<{
  algorithm: string;
  challenge: string;
  encryptedKey: string;
  iv: string;
  ciphertext: string;
}>;
