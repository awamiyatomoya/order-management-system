import type { SuspectedDuplicate } from "@/lib/billing/duplicates";
import type {
  BillingClient,
  BillingSupplierMode,
  MonthlyBillingResult,
} from "@/lib/monthly-billing";

// 「請求・発注」画面とサーバー側でやり取りするデータの形。

export type BillingPartnerKind = "wholesaler" | "maker";

export type BillingPartnerSetting = {
  id: string;
  kind: BillingPartnerKind;
  name: string;
  freeePartnerId: number | null;
  paymentMonthOffset: number | null;
  paymentDay: number | null;
  returnSlipFormat: "oyama" | null;
  autoCreateEnabled: boolean;
};

/** freeeの取引先（設定画面で、名前で選ぶための一覧）。 */
export type FreeePartnerOption = {
  id: number;
  name: string;
};

export type BillingSupplierSetting = {
  id: string;
  clientId: string;
  clientName: string;
  name: string;
  billingPartnerId: string | null;
  billingMode: BillingSupplierMode;
};

export type CompanyHoliday = {
  date: string;
  name: string;
};

export type BillingSettingsData = {
  partners: BillingPartnerSetting[];
  suppliers: BillingSupplierSetting[];
  clients: BillingClient[];
  holidays: CompanyHoliday[];
};

/** freeeに作成済みの帳票の状態。 */
export type BillingDocumentState = {
  state: "none" | "in_progress" | "synced" | "cancelled" | "error";
  freeeNumber: string;
  freeeUrl: string;
  sendingStatus: string;
  /** 前回freeeへ送った内容と、今の計算結果が違う。 */
  hasDiff: boolean;
  /** 送付済みの帳票を後から更新した日時。 */
  updatedAfterSentAt: string | null;
  lastError: string;
  syncedAt: string | null;
  /** 請求日・発注日を例外的に指定してあるときの日付（YYYY-MM-DD）。 */
  documentDateOverride: string | null;
  /** 入金期日を例外的に指定してあるときの日付（YYYY-MM-DD）。 */
  paymentDateOverride: string | null;
  /** 作成の前にfreeeで見つかった、二重かもしれない帳票（人が作ったと思われるもの）。 */
  suspectedDuplicates: SuspectedDuplicate[];
  /** 二重かもしれない帳票があると分かったうえで、人が作成を指示した日時。 */
  duplicateAcknowledgedAt: string | null;
};

export type FreeeConnectionStatus = {
  /** 必要な環境変数がそろっているか。 */
  configured: boolean;
  /** 未設定の環境変数の名前（値は含まない）。 */
  missingVariables: string[];
  connected: boolean;
  connectedByName: string;
  /** この環境からfreeeへの作成・更新・取消ができるか。 */
  writeEnabled: boolean;
  lastError: string;
};

export type BillingPreviewData = MonthlyBillingResult & {
  /** 対象月の最終営業日（自動作成の予定日）。 */
  lastBusinessDay: string | null;
  /** メーカー（クライアント）のIDから名前を引く表。 */
  clientNames: Record<string, string>;
  /** 帳票ごとのfreee上の状態。キーは「種別|宛先ID|メーカーID」。 */
  documentStates: Record<string, BillingDocumentState>;
  freee: FreeeConnectionStatus;
};

export type BillingActionResult<T = undefined> =
  | (T extends undefined ? { ok: true; message?: string } : { ok: true; data: T; message?: string })
  | { ok: false; message: string };

export const BILLING_MIGRATION_HINT =
  "請求用のテーブルがまだDBにありません。マイグレーション（20261201120000_create_billing_tables.sql）を適用してください。";
