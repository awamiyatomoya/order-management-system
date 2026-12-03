import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// freeeのトークンをDBに保存する前に暗号化する（AES-256-GCM）。
// 鍵は環境変数 FREEE_TOKEN_ENCRYPTION_KEY に、32バイトをbase64にした文字列で入れる。
// DBのバックアップやダンプが外に出ても、鍵が無ければトークンを使えないようにするため。

const PREFIX = "v1";

function decodeKey(encodedKey: string) {
  const key = Buffer.from(encodedKey, "base64");

  if (key.length !== 32) {
    throw new Error("FREEE_TOKEN_ENCRYPTION_KEY は32バイトをbase64にした文字列で設定してください。");
  }

  return key;
}

export function encryptSecret(plainText: string, encodedKey: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", decodeKey(encodedKey), iv);
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);

  return [PREFIX, iv.toString("base64"), cipher.getAuthTag().toString("base64"), encrypted.toString("base64")].join(
    ":",
  );
}

export function decryptSecret(encryptedText: string, encodedKey: string) {
  const [prefix, iv, tag, data] = encryptedText.split(":");

  if (prefix !== PREFIX || !iv || !tag || data === undefined) {
    throw new Error("保存されているfreeeのトークンを読めません。freeeに接続し直してください。");
  }

  const decipher = createDecipheriv("aes-256-gcm", decodeKey(encodedKey), Buffer.from(iv, "base64"));

  decipher.setAuthTag(Buffer.from(tag, "base64"));

  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}
