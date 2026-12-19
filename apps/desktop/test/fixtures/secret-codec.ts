import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SecretCodec } from "../../src/service-definitions.js";

/** Exercise encrypted stores with an ephemeral key, without accessing the OS keychain. */
export function testSecretCodec(): SecretCodec {
  const key = randomBytes(32);
  return {
    available: async () => true,
    async encrypt(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    async decrypt(value) {
      const cipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
      cipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString("utf8");
    },
  };
}
