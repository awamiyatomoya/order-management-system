import { needsAttention } from "@/lib/billing/sync-plan";
import type { SyncOutcome, SyncSummary } from "@/lib/billing/sync";
import type { BillingDocumentKind } from "@/lib/monthly-billing";

// 作成結果をSlackに知らせる文面を作る（純粋な文字列の組み立てだけ）。
// 書式は、立替請求の通知（同じチャンネルに流れている）に合わせている。

const KIND_LABELS: Record<BillingDocumentKind, string> = {
  wholesaler_invoice: "請求書",
  maker_purchase_order: "発注書",
  minimum_fee_invoice: "最低手数料の差額請求",
};

function yen(amount: number | null) {
  return amount === null ? "" : `¥${amount.toLocaleString("ja-JP")}`;
}

function monthLabel(month: string) {
  const [year, monthNumber] = month.split("-");

  return `${year}年${Number(monthNumber)}月分`;
}

function line(outcome: SyncOutcome) {
  const link = outcome.freeeUrl ? `　<${outcome.freeeUrl}|freeeで開く>` : "";
  const number = outcome.freeeNumber ? `　${outcome.freeeNumber}` : "";
  const amount = outcome.totalAmount === null ? "" : `：${yen(outcome.totalAmount)}（税込）`;

  return `■ ${KIND_LABELS[outcome.kind]}｜${outcome.partnerName}${amount}${number}${link}`;
}

/** Slackに投稿する文面。知らせることが無ければ null。 */
export function formatSyncSummaryForSlack(summary: SyncSummary, options: { trigger: "auto" | "manual" }) {
  const created = summary.outcomes.filter((outcome) => outcome.action === "create");
  const updated = summary.outcomes.filter((outcome) => outcome.action === "update");
  const cancelled = summary.outcomes.filter((outcome) => outcome.action === "cancel");
  const attention = summary.outcomes.filter((outcome) => needsAttention(outcome.action));
  const resend = updated.filter((outcome) => outcome.updatedAfterSent);

  if (
    created.length === 0 &&
    updated.length === 0 &&
    cancelled.length === 0 &&
    attention.length === 0 &&
    summary.globalIssues.length === 0 &&
    summary.remaining === 0
  ) {
    return null;
  }

  const label = monthLabel(summary.month);
  const mention = attention.length > 0 || resend.length > 0 ? "<!channel> " : "";
  const head =
    created.length + updated.length > 0
      ? `${mention}【月次請求・発注】${label}の帳票をfreeeに${options.trigger === "auto" ? "自動で" : ""}作成・更新しました。`
      : `${mention}【月次請求・発注】${label}の帳票で確認が必要です。`;
  const parts = [head];

  if (created.length > 0) {
    parts.push(`作成（${created.length}件）\n${created.map(line).join("\n")}`);
  }

  if (updated.length > 0) {
    parts.push(
      `更新（${updated.length}件）\n${updated
        .map((outcome) => `${line(outcome)}${outcome.updatedAfterSent ? "　※送付済みを更新。送り直してください" : ""}`)
        .join("\n")}`,
    );
  }

  if (cancelled.length > 0) {
    parts.push(`取消（${cancelled.length}件）\n${cancelled.map(line).join("\n")}`);
  }

  if (attention.length > 0) {
    parts.push(
      `❌ 確認が必要（${attention.length}件）\n${attention
        .map((outcome) => `・${KIND_LABELS[outcome.kind]}｜${outcome.partnerName}：${outcome.message}`)
        .join("\n")}`,
    );
  }

  if (summary.globalIssues.length > 0) {
    parts.push(`⚠️ 注意\n${summary.globalIssues.map((issue) => `・${issue.message}`).join("\n")}`);
  }

  if (summary.remaining > 0) {
    parts.push(`時間の都合で ${summary.remaining}件が未処理です。続きは次の実行で処理します。`);
  }

  if (created.length + updated.length > 0) {
    parts.push("※内容を確認し、freeeから取引先へ送付してください。");
  }

  return parts.join("\n");
}
