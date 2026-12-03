"use server";

import { revalidatePath } from "next/cache";
import { lastBusinessDayOfMonth } from "@/lib/business-days";
import { parseSuspectedDuplicates } from "@/lib/billing/duplicates";
import { assertMonth, readMonthlyBillingInput } from "@/lib/billing/read";
import {
  billingDocumentKey,
  dateOverrideOfRow,
  fingerprintBillingDocument,
  syncBillingMonth,
  type SyncSummary,
  type SyncTarget,
} from "@/lib/billing/sync";
import { formatSyncSummaryForSlack } from "@/lib/billing/sync-report";
import {
  BILLING_MIGRATION_HINT,
  type BillingActionResult,
  type BillingDocumentState,
  type BillingPreviewData,
  type FreeeConnectionStatus,
} from "@/lib/billing/types";
import { missingFreeeVariables } from "@/lib/freee/config";
import { buildMonthlyBilling, type ClientMonthSummary } from "@/lib/monthly-billing";
import { notifySlack } from "@/lib/slack";
import { requirePermission } from "@/lib/supabase/auth-actions";
import { createServerSupabaseClient, hasSupabaseServerEnv } from "./server";

// 月次の請求書・発注書のプレビューと、freeeへの作成・更新。

/** この処理は freee を何度も呼ぶので、1回の呼び出しで使う時間の上限を決めておく。 */
const SYNC_TIME_BUDGET_MS = 45_000;

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>;

function describeError(prefix: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);

  if (/schema cache|does not exist|Could not find the table/i.test(message)) {
    return BILLING_MIGRATION_HINT;
  }

  return `${prefix}: ${message}`;
}

async function readFreeeStatus(supabase: SupabaseClient): Promise<FreeeConnectionStatus> {
  const missingVariables = [...missingFreeeVariables()];
  const companyId = Number(process.env.FREEE_COMPANY_ID);
  const status: FreeeConnectionStatus = {
    configured: missingVariables.length === 0,
    missingVariables,
    connected: false,
    connectedByName: "",
    writeEnabled: process.env.FREEE_WRITE_ENABLED?.trim() === "true",
    lastError: "",
  };

  if (!Number.isSafeInteger(companyId) || companyId <= 0) {
    return status;
  }

  // トークンの列は読まない。接続の有無と、最後のエラーだけを見る。
  const { data, error } = await supabase
    .from("freee_connections")
    .select("company_id, connected_by_name, last_error")
    .eq("company_id", companyId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  if (data) {
    status.connected = true;
    status.connectedByName = String(data.connected_by_name ?? "");
    status.lastError = String(data.last_error ?? "");
  }

  return status;
}

/** freeeの設定と接続の状態（設定タブの表示用）。 */
export async function readFreeeConnectionStatus(): Promise<
  BillingActionResult<FreeeConnectionStatus & { isAdmin: boolean }>
> {
  const access = await requirePermission("billing", "view");
  if (!access.ok) {
    return access;
  }

  try {
    const status = await readFreeeStatus(createServerSupabaseClient());

    return { ok: true, data: { ...status, isAdmin: access.user.isAdmin } };
  } catch (error) {
    return { ok: false, message: describeError("freeeの接続状態を読めませんでした", error) };
  }
}

export async function previewMonthlyBilling(
  month: string,
): Promise<BillingActionResult<BillingPreviewData>> {
  const access = await requirePermission("billing", "view");
  if (!access.ok) {
    return access;
  }

  try {
    assertMonth(month);
  } catch {
    return { ok: false, message: "対象月を選んでください。" };
  }

  if (!hasSupabaseServerEnv()) {
    return { ok: false, message: "Supabase環境変数が未設定のため、帳票を計算できません。" };
  }

  const supabase = createServerSupabaseClient();

  try {
    const [input, holidaysResult, rowsResult, freee] = await Promise.all([
      readMonthlyBillingInput(supabase, month),
      supabase.from("company_holidays").select("holiday_date"),
      supabase
        .from("billing_documents")
        .select(
          "kind, billing_partner_id, client_id, state, freee_document_number, freee_report_url, freee_sending_status, synced_fingerprint, updated_after_sent_at, last_error, synced_at, document_date_override, payment_date_override, suspected_duplicates, duplicate_acknowledged_at",
        )
        .eq("month", month),
      readFreeeStatus(supabase),
    ]);

    if (holidaysResult.error) {
      throw new Error(holidaysResult.error.message);
    }
    if (rowsResult.error) {
      throw new Error(rowsResult.error.message);
    }

    const holidays = ((holidaysResult.data ?? []) as { holiday_date: string }[]).map(
      (row) => row.holiday_date,
    );
    const billing = buildMonthlyBilling(input);
    const partners = new Map(input.partners.map((partner) => [partner.id, partner]));
    const documents = new Map(billing.documents.map((document) => [billingDocumentKey(document), document]));
    const documentStates: Record<string, BillingDocumentState> = {};

    for (const row of (rowsResult.data ?? []) as {
      kind: string;
      billing_partner_id: string;
      client_id: string | null;
      state: BillingDocumentState["state"];
      freee_document_number: string | null;
      freee_report_url: string | null;
      freee_sending_status: string | null;
      synced_fingerprint: string | null;
      updated_after_sent_at: string | null;
      last_error: string | null;
      synced_at: string | null;
      document_date_override: string | null;
      payment_date_override: string | null;
      suspected_duplicates: unknown;
      duplicate_acknowledged_at: string | null;
    }[]) {
      const key = billingDocumentKey({
        kind: row.kind,
        billingPartnerId: row.billing_partner_id,
        clientId: row.client_id,
      });
      const document = documents.get(key);
      const partner = partners.get(row.billing_partner_id);
      // 日付を例外的に指定した帳票は、その日付で比べる（指定しただけで「差分あり」にしない）。
      const fingerprint =
        document && partner ? fingerprintBillingDocument(document, partner, dateOverrideOfRow(row)) : null;

      documentStates[key] = {
        state: row.state,
        freeeNumber: row.freee_document_number ?? "",
        freeeUrl: row.freee_report_url ?? "",
        sendingStatus: row.freee_sending_status ?? "",
        hasDiff: row.state === "synced" && Boolean(fingerprint) && fingerprint !== row.synced_fingerprint,
        updatedAfterSentAt: row.updated_after_sent_at,
        lastError: row.last_error ?? "",
        syncedAt: row.synced_at,
        documentDateOverride: row.document_date_override,
        paymentDateOverride: row.payment_date_override,
        suspectedDuplicates: parseSuspectedDuplicates(row.suspected_duplicates),
        duplicateAcknowledgedAt: row.duplicate_acknowledged_at,
      };
    }

    return {
      ok: true,
      data: {
        ...billing,
        lastBusinessDay: lastBusinessDayOfMonth(month, holidays),
        clientNames: Object.fromEntries(input.clients.map((client) => [client.id, client.name])),
        documentStates,
        freee,
      },
    };
  } catch (error) {
    return { ok: false, message: describeError("帳票を計算できませんでした", error) };
  }
}

/** 振り込み管理の画面に出す、メーカー×月の返品控除後の集計。返品が無ければ null。 */
export async function readClientMonthReturnSummary(
  clientId: string,
  month: string,
): Promise<BillingActionResult<ClientMonthSummary | null>> {
  const access = await requirePermission("payouts", "view");
  if (!access.ok) {
    return access;
  }

  try {
    assertMonth(month);
  } catch {
    return { ok: false, message: "対象月を選んでください。" };
  }

  if (!clientId || !hasSupabaseServerEnv()) {
    return { ok: true, data: null };
  }

  try {
    const input = await readMonthlyBillingInput(createServerSupabaseClient(), month);

    if (!input.returns.some((returned) => returned.clientId === clientId)) {
      return { ok: true, data: null };
    }

    const summary = buildMonthlyBilling(input).clientSummaries.find((entry) => entry.clientId === clientId);

    return { ok: true, data: summary ?? null };
  } catch (error) {
    return { ok: false, message: describeError("返品を読めませんでした", error) };
  }
}

/**
 * 対象月の帳票をfreeeに作成・更新する。only を渡すと、その帳票だけを処理する。
 * 時間の上限までに終わらなかった分は remaining に残るので、もう一度実行すると続きから処理する。
 * acknowledgeExisting は、二重かもしれない帳票がfreeeにあると分かったうえで作るときだけ true にする（only が必要）。
 */
export async function syncMonthlyBilling(
  month: string,
  only?: SyncTarget,
  options?: { acknowledgeExisting?: boolean },
): Promise<BillingActionResult<SyncSummary>> {
  const access = await requirePermission("billing", "edit");
  if (!access.ok) {
    return access;
  }

  try {
    assertMonth(month);
  } catch {
    return { ok: false, message: "対象月を選んでください。" };
  }

  const missing = missingFreeeVariables();

  if (missing.length > 0) {
    return { ok: false, message: `freee連携の環境変数が未設定です: ${missing.join(", ")}` };
  }

  const acknowledgeExisting = options?.acknowledgeExisting === true;

  if (acknowledgeExisting && !only) {
    return { ok: false, message: "二重の確認を飛ばして作るときは、帳票を1枚指定してください。" };
  }

  const supabase = createServerSupabaseClient();
  const { data: run } = await supabase
    .from("billing_runs")
    .insert({ month, trigger_type: "manual", actor_name: access.user.displayName })
    .select("id")
    .single();

  try {
    const summary = await syncBillingMonth(supabase, month, {
      actorName: access.user.displayName,
      deadlineMs: Date.now() + SYNC_TIME_BUDGET_MS,
      only,
      acknowledgeExisting,
    });
    const failed = summary.outcomes.some(
      (outcome) => outcome.action === "failed" || outcome.action === "mismatch",
    );

    if (run?.id) {
      await supabase
        .from("billing_runs")
        .update({
          status: summary.remaining > 0 || failed ? "partial" : "completed",
          finished_at: new Date().toISOString(),
          summary: { outcomes: summary.outcomes, remaining: summary.remaining },
        })
        .eq("id", run.id);
    }

    const slackText = formatSyncSummaryForSlack(summary, { trigger: "manual" });

    if (slackText) {
      await notifySlack(slackText);
    }

    revalidatePath("/billing");

    return { ok: true, data: summary };
  } catch (error) {
    const message = describeError("freeeに帳票を作成できませんでした", error);

    if (run?.id) {
      await supabase
        .from("billing_runs")
        .update({ status: "failed", finished_at: new Date().toISOString(), summary: { error: message } })
        .eq("id", run.id);
    }

    return { ok: false, message };
  }
}
