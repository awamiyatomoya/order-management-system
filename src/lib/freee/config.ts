// freee連携の設定（環境変数）。値そのものは画面やログに出さない。

export type FreeeConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  companyId: number;
  encryptionKey: string;
  /** true のときだけ、freeeへの作成・更新・取消を行う。 */
  writeEnabled: boolean;
};

const REQUIRED_VARIABLES = [
  "FREEE_CLIENT_ID",
  "FREEE_CLIENT_SECRET",
  "FREEE_REDIRECT_URI",
  "FREEE_COMPANY_ID",
  "FREEE_TOKEN_ENCRYPTION_KEY",
] as const;

export const FREEE_AUTHORIZE_URL = "https://accounts.secure.freee.co.jp/public_api/authorize";
export const FREEE_TOKEN_URL = "https://accounts.secure.freee.co.jp/public_api/token";
export const FREEE_INVOICE_API_BASE = "https://api.freee.co.jp/iv";
/** 会計API。取引先の一覧を読むのに使う。 */
export const FREEE_ACCOUNTING_API_BASE = "https://api.freee.co.jp/api/1";

/** 未設定の環境変数の名前を返す。全部そろっていれば空。 */
export function missingFreeeVariables() {
  return REQUIRED_VARIABLES.filter((name) => !process.env[name]?.trim());
}

export function getFreeeConfig(): FreeeConfig {
  const missing = missingFreeeVariables();

  if (missing.length > 0) {
    throw new Error(`freee連携の環境変数が未設定です: ${missing.join(", ")}`);
  }

  const companyId = Number(process.env.FREEE_COMPANY_ID);

  if (!Number.isSafeInteger(companyId) || companyId <= 0) {
    throw new Error("FREEE_COMPANY_ID は事業所IDの数字で設定してください。");
  }

  return {
    clientId: process.env.FREEE_CLIENT_ID!.trim(),
    clientSecret: process.env.FREEE_CLIENT_SECRET!.trim(),
    redirectUri: process.env.FREEE_REDIRECT_URI!.trim(),
    companyId,
    encryptionKey: process.env.FREEE_TOKEN_ENCRYPTION_KEY!.trim(),
    writeEnabled: process.env.FREEE_WRITE_ENABLED?.trim() === "true",
  };
}
