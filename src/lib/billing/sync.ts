import { createHash, randomUUID } from "node:crypto";
import {
  describeSuspectedDuplicates,
  duplicateSearchWindow,
  findSuspectedDuplicates,
  type SuspectedDuplicate,
} from "@/lib/billing/duplicates";
import { readMonthlyBillingInput } from "@/lib/billing/read";
import { decideSyncAction, type SyncAction } from "@/lib/billing/sync-plan";
import { createFreeeApi, type FreeeApi, type FreeeDocument } from "@/lib/freee/client";
import {
  assertBillingDateOverride,
  billingDocumentDate,
  buildBillingMarker,
  buildFreeeDocumentRequest,
  describeBillingDocumentForDiff,
  type BillingDateOverride,
  type FreeeDocumentEndpoint,
  type FreeeDocumentRequest,
} from "@/lib/freee-payloads";
import {
  buildMonthlyBilling,
  type BillingDocumentDraft,
  type BillingDocumentKind,
  type BillingIssue,
} from "@/lib/monthly-billing";
import type { createServerSupabaseClient } from "@/lib/supabase/server";

// 計算した帳票をfreeeに反映する（サーバー専用）。画面のボタンと、最終営業日の自動実行の両方から使う。
//
// 二重作成を防ぐ仕組み
// - 帳票ごとにDBの行へ「処理中」の印を付け、同時に動いた別の処理は手を出さない。
// - freeeの社内メモに帳票を見分ける印を入れ、作成の前に同じ印の帳票が無いか探す
//   （freeeには作れたのにDBへ記録する前に落ちた場合でも、次の実行で同じ帳票を見つけて使う）。
// - 作成に成功したら、検算より先にfreeeの帳票IDをDBへ記録する。
// - 同じ取引先に、アプリの印が無い帳票（人がfreeeの画面で作ったもの）が対象月のあたりにあれば、
//   作成を止めて人に確かめてもらう。人が画面で「それでも作る」を選んだときだけ作る。

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>;

export type SyncOutcomeAction =
  | SyncAction
  | "failed"
  | "mismatch"
  | "skipped_busy"
  | "not_auto"
  /** 手で作った帳票と二重になるかもしれないので、作成を止めた。 */
  | "duplicate_suspected";

export type SyncOutcome = {
  kind: BillingDocumentKind;
  partnerName: string;
  billingPartnerId: string | null;
  clientId: string | null;
  action: SyncOutcomeAction;
  amountExcludingTax: number | null;
  totalAmount: number | null;
  freeeNumber: string;
  freeeUrl: string;
  /** 送付済みの帳票を更新した（再送付が必要）。 */
  updatedAfterSent: boolean;
  message: string;
};

export type SyncSummary = {
  month: string;
  outcomes: SyncOutcome[];
  globalIssues: BillingIssue[];
  /** 時間切れで今回は処理しなかった帳票の数。 */
  remaining: number;
};

export type SyncTarget = {
  kind: BillingDocumentKind;
  billingPartnerId: string;
  clientId: string | null;
};

export type SyncOptions = {
  actorName: string;
  /** true なら、自動作成が有効な宛先だけを対象にする（最終営業日の自動実行）。 */
  onlyAutoEnabled?: boolean;
  /** この時刻（ミリ秒）を過ぎたら、残りは次回に回す。 */
  deadlineMs?: number;
  /** 指定した帳票だけを処理する。 */
  only?: SyncTarget;
  /**
   * 請求日・入金期日の例外指定。only と一緒に渡したときだけ使う（月全体には掛けない）。
   * 帳票の行に保存するので、次に作り直すときも同じ日付になる。
   */
  dateOverride?: BillingDateOverride;
  /**
   * 二重かもしれない帳票がfreeeにあっても作成する。人が画面で確かめたうえで選んだときだけ true にする。
   * only と一緒に渡したときだけ使う（月全体には掛けない）。
   */
  acknowledgeExisting?: boolean;
};

type DocumentRow = {
  id: string;
  month: string;
  kind: BillingDocumentKind;
  billing_partner_id: string;
  client_id: string | null;
  state: "none" | "in_progress" | "synced" | "cancelled" | "error";
  attempt_started_at: string | null;
  freee_document_id: number | string | null;
  freee_document_number: string | null;
  freee_report_url: string | null;
  freee_sending_status: string | null;
  synced_fingerprint: string | null;
  superseded: unknown;
  document_date_override: string | null;
  payment_date_override: string | null;
  duplicate_acknowledged_at: string | null;
};

type PartnerRow = {
  id: string;
  name: string;
  freee_partner_id: number | string | null;
  payment_month_offset: number | null;
  payment_day: number | null;
  auto_create_enabled: boolean;
};

const DOCUMENT_COLUMNS =
  "id, month, kind, billing_partner_id, client_id, state, attempt_started_at, freee_document_id, freee_document_number, freee_report_url, freee_sending_status, synced_fingerprint, superseded, document_date_override, payment_date_override, duplicate_acknowledged_at";

const ATTEMPT_TIMEOUT_MS = 5 * 60 * 1000;

function targetKey(target: { kind: string; billingPartnerId: string | null; clientId: string | null }) {
  return `${target.kind}|${target.billingPartnerId ?? ""}|${target.clientId ?? ""}`;
}

function endpointOf(kind: BillingDocumentKind): FreeeDocumentEndpoint {
  return kind === "maker_purchase_order" ? "purchase_orders" : "invoices";
}

function fingerprintOf(request: FreeeDocumentRequest, document: BillingDocumentDraft) {
  return createHash("sha256").update(describeBillingDocumentForDiff(request, document)).digest("hex");
}

/** 帳票と宛先の設定から指紋を作る。画面で「前回送った内容との差分」を出すために使う。作れない帳票は null。 */
export function fingerprintBillingDocument(
  document: BillingDocumentDraft,
  partner: { freeePartnerId: number | null; paymentMonthOffset: number | null; paymentDay: number | null },
  dateOverride?: BillingDateOverride | null,
) {
  if (document.blocked || document.lines.length === 0 || partner.freeePartnerId === null) {
    return null;
  }

  try {
    const request = buildFreeeDocumentRequest(document, {
      // 事業所IDは指紋に含めないので、ここでは仮の値でよい。
      companyId: 0,
      freeePartnerId: partner.freeePartnerId,
      paymentTerms:
        partner.paymentMonthOffset !== null && partner.paymentDay !== null
          ? { monthOffset: partner.paymentMonthOffset, day: partner.paymentDay }
          : null,
      dateOverride,
    });

    return fingerprintOf(request, document);
  } catch {
    return null;
  }
}

export function billingDocumentKey(target: {
  kind: string;
  billingPartnerId: string | null;
  clientId: string | null;
}) {
  return targetKey(target);
}

/** 帳票の行に保存してある日付の例外指定。指定が無ければ null。 */
export function dateOverrideOfRow(row: {
  document_date_override: string | null;
  payment_date_override: string | null;
}): BillingDateOverride | null {
  if (!row.document_date_override && !row.payment_date_override) {
    return null;
  }

  return { documentDate: row.document_date_override, paymentDate: row.payment_date_override };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** 対象月の帳票をfreeeに反映する。 */
export async function syncBillingMonth(
  supabase: SupabaseClient,
  month: string,
  options: SyncOptions,
): Promise<SyncSummary> {
  const api = createFreeeApi(supabase);
  const input = await readMonthlyBillingInput(supabase, month);
  const billing = buildMonthlyBilling(input);
  const [partnersResult, rowsResult] = await Promise.all([
    supabase
      .from("billing_partners")
      .select("id, name, freee_partner_id, payment_month_offset, payment_day, auto_create_enabled"),
    supabase.from("billing_documents").select(DOCUMENT_COLUMNS).eq("month", month),
  ]);

  if (partnersResult.error) {
    throw new Error(`請求先を読めませんでした: ${partnersResult.error.message}`);
  }
  if (rowsResult.error) {
    throw new Error(`帳票の記録を読めませんでした: ${rowsResult.error.message}`);
  }

  const partners = new Map(((partnersResult.data ?? []) as PartnerRow[]).map((partner) => [partner.id, partner]));
  const rows = new Map(
    ((rowsResult.data ?? []) as DocumentRow[]).map((row) => [
      targetKey({ kind: row.kind, billingPartnerId: row.billing_partner_id, clientId: row.client_id }),
      row,
    ]),
  );
  const desired = new Map(billing.documents.map((document) => [targetKey(document), document]));
  const outcomes: SyncOutcome[] = [];
  let remaining = 0;

  if (options.dateOverride) {
    // 月全体に同じ日付を掛けると、関係のない帳票の日付まで変わる。必ず1枚を指定させる。
    if (!options.only) {
      throw new Error("日付の例外指定は、帳票を1枚指定したときだけ使えます。");
    }

    assertBillingDateOverride(options.dateOverride);
  }

  // 月全体に掛けると、確かめていない帳票まで作ってしまう。必ず1枚を指定させる。
  if (options.acknowledgeExisting && !options.only) {
    throw new Error("二重の確認を飛ばす指定は、帳票を1枚指定したときだけ使えます。");
  }

  // 今の計算で作るべき帳票と、以前作ったが今は不要になった帳票の両方を見る。
  const keys = [...new Set([...desired.keys(), ...rows.keys()])];

  for (const key of keys) {
    const document = desired.get(key) ?? null;
    const row = rows.get(key) ?? null;
    const kind = document?.kind ?? row!.kind;
    const billingPartnerId = document?.billingPartnerId ?? row?.billing_partner_id ?? null;
    const clientId = document?.clientId ?? row?.client_id ?? null;
    const partner = billingPartnerId ? partners.get(billingPartnerId) : undefined;
    const base = {
      kind,
      partnerName: document?.partnerName ?? partner?.name ?? "",
      billingPartnerId,
      clientId,
      amountExcludingTax: document?.amountExcludingTax ?? null,
      totalAmount: document?.totalAmount ?? null,
      freeeNumber: row?.freee_document_number ?? "",
      freeeUrl: row?.freee_report_url ?? "",
      updatedAfterSent: false,
    };

    if (options.only && targetKey(options.only) !== key) {
      continue;
    }

    // 不要になった行のうち、freeeに帳票が無いものは何もしなくてよい。
    if (!document && (!row || !row.freee_document_id || row.state === "cancelled")) {
      continue;
    }

    if (options.onlyAutoEnabled && !partner?.auto_create_enabled) {
      outcomes.push({ ...base, action: "not_auto", message: "自動作成の対象外の宛先です。" });
      continue;
    }

    // 宛先が未設定の帳票は、記録する行も作れない。freeeに触らず、止める理由だけ返す。
    if (!billingPartnerId || !partner) {
      outcomes.push({
        ...base,
        action: "blocked",
        message: (document?.issues ?? []).map((issue) => issue.message).join(" ") || "宛先が設定されていません。",
      });
      continue;
    }

    if (options.deadlineMs && Date.now() > options.deadlineMs) {
      remaining += 1;
      continue;
    }

    outcomes.push(
      await syncOne({
        supabase,
        api,
        month,
        document,
        row,
        partner,
        base,
        actorName: options.actorName,
        target: { kind, billingPartnerId, clientId },
        dateOverride: options.dateOverride ?? null,
        acknowledgeExisting: options.acknowledgeExisting === true,
      }),
    );
  }

  return { month, outcomes, globalIssues: billing.globalIssues, remaining };
}

async function syncOne(context: {
  supabase: SupabaseClient;
  api: FreeeApi;
  month: string;
  document: BillingDocumentDraft | null;
  row: DocumentRow | null;
  partner: PartnerRow;
  base: Omit<SyncOutcome, "action" | "message">;
  actorName: string;
  target: SyncTarget;
  /** 今回あらたに指定された日付。null なら、行に保存してある指定（あれば）をそのまま使う。 */
  dateOverride: BillingDateOverride | null;
  /** 二重かもしれない帳票があっても作成する（人が画面で確かめた）。 */
  acknowledgeExisting: boolean;
}): Promise<SyncOutcome> {
  const { supabase, api, month, document, partner, base, target } = context;
  const blockedMessage = (document?.issues ?? [])
    .filter((issue) => issue.severity === "block")
    .map((issue) => issue.message)
    .join(" ");

  // 作成を止める帳票は、freeeを呼ばずに結果だけ返す（以前作った帳票が残っていれば、その旨を知らせる）。
  if (document?.blocked) {
    const hasRemote = Boolean(context.row?.freee_document_id) && context.row?.state !== "cancelled";

    return {
      ...base,
      action: hasRemote ? "blocked_existing" : "blocked",
      message: hasRemote
        ? `${blockedMessage} freeeには以前作成した帳票が残っています。内容を確認してください。`
        : blockedMessage,
    };
  }

  let row: DocumentRow;

  try {
    row = context.row ?? (await ensureRow(supabase, month, target));

    // 日付の指定は、freeeを呼ぶ前に行へ保存する。途中で失敗しても、次の実行で同じ日付になる。
    if (context.dateOverride) {
      const values = {
        document_date_override: context.dateOverride.documentDate,
        payment_date_override: context.dateOverride.paymentDate,
      };
      const { error } = await supabase.from("billing_documents").update(values).eq("id", row.id);

      if (error) {
        throw new Error(`日付の指定を保存できませんでした: ${error.message}`);
      }

      row = { ...row, ...values };
    }
  } catch (error) {
    return { ...base, action: "failed", message: errorMessage(error) };
  }

  const dateOverride = dateOverrideOfRow(row);

  // 「処理中」の印を付ける。別の処理が作業中（5分以内）なら手を出さない。
  const attemptToken = randomUUID();
  const staleBefore = new Date(Date.now() - ATTEMPT_TIMEOUT_MS).toISOString();
  const { data: claimed, error: claimError } = await supabase
    .from("billing_documents")
    .update({ state: "in_progress", attempt_token: attemptToken, attempt_started_at: new Date().toISOString() })
    .eq("id", row.id)
    .or(`state.neq.in_progress,attempt_started_at.lt.${staleBefore}`)
    .select("id");

  if (claimError) {
    return { ...base, action: "failed", message: `帳票の記録を更新できませんでした: ${claimError.message}` };
  }

  if (!claimed || claimed.length === 0) {
    return { ...base, action: "skipped_busy", message: "別の処理がこの帳票を作成中のため、今回は何もしませんでした。" };
  }

  const finish = async (values: Record<string, unknown>) => {
    const { error } = await supabase
      .from("billing_documents")
      .update({ ...values, attempt_token: null, attempt_started_at: null, updated_by_name: context.actorName })
      .eq("id", row.id)
      .eq("attempt_token", attemptToken);

    if (error) {
      throw new Error(`帳票の記録を保存できませんでした: ${error.message}`);
    }
  };
  const previousState = row.state === "in_progress" ? "error" : row.state;
  const endpoint = endpointOf(target.kind);

  try {
    const request = document
      ? buildFreeeDocumentRequest(document, {
          companyId: api.config.companyId,
          freeePartnerId: Number(partner.freee_partner_id),
          paymentTerms:
            partner.payment_month_offset !== null && partner.payment_day !== null
              ? { monthOffset: partner.payment_month_offset, day: partner.payment_day }
              : null,
          dateOverride,
        })
      : null;
    const fingerprint = request && document ? fingerprintOf(request, document) : "";
    const superseded = Array.isArray(row.superseded) ? [...row.superseded] : [];
    let remote: FreeeDocument | null = row.freee_document_id
      ? await api.getDocument(endpoint, Number(row.freee_document_id))
      : null;
    let syncedFingerprint = row.synced_fingerprint;

    // freee側で人が取消した・削除した帳票は、無いものとして扱い、以前のIDを履歴に残す。
    if (row.freee_document_id && (!remote || remote.cancelStatus === "canceled")) {
      superseded.push({ id: Number(row.freee_document_id), at: new Date().toISOString(), reason: "freee側で取消・削除" });
      remote = null;
      syncedFingerprint = null;
    }

    // 人がfreeeの画面で作ったと思われる、同じ取引先の帳票。
    let suspects: SuspectedDuplicate[] = [];

    // DBに記録が無くても、同じ印の帳票がfreeeにあれば、それを使う（二重作成の防止）。
    if (!remote && document && request) {
      const marker = buildBillingMarker(document);
      const candidates = await api.listDocuments(endpoint, {
        partnerId: Number(partner.freee_partner_id),
        // 対象月のあたりの日付で探す。日付を指定した帳票は、その日付も範囲に入れる。
        ...duplicateSearchWindow(month, dateOverride?.documentDate ?? billingDocumentDate(month)),
      });

      remote = candidates.find((candidate) => candidate.memo === marker) ?? null;
      syncedFingerprint = null;

      if (!remote) {
        suspects = findSuspectedDuplicates(candidates, document.totalAmount);
      }
    }

    const action = decideSyncAction({
      desired: document ? { blocked: false, fingerprint } : null,
      remote: remote ? { dealStatus: remote.dealStatus, paymentStatus: remote.paymentStatus } : null,
      syncedFingerprint,
    });

    if (action === "none") {
      await finish({ state: "none", freee_document_id: null, superseded });

      return { ...base, action, message: "作成する帳票はありません。" };
    }

    if (action === "needs_manual_cancel") {
      await finish({ state: previousState, last_error: "不要になったが、取引登録済みまたは入金済みのため自動では取消していない" });

      return {
        ...base,
        action,
        freeeNumber: remote?.number ?? base.freeeNumber,
        freeeUrl: remote?.reportUrl ?? base.freeeUrl,
        message:
          "この帳票は不要になりましたが、freeeで取引登録済みまたは入金済みのため、自動では取消していません。freeeで確認してください。",
      };
    }

    if (action === "cancel" && remote) {
      await api.cancelDocument(endpoint, remote.id);
      await finish({
        state: "cancelled",
        freee_cancel_status: "canceled",
        synced_fingerprint: null,
        last_error: null,
        superseded,
      });

      return {
        ...base,
        action,
        freeeNumber: remote.number,
        freeeUrl: remote.reportUrl,
        message: "不要になったため、freeeの帳票を取消しました。",
      };
    }

    if (!document || !request) {
      throw new Error("帳票の内容を組み立てられませんでした。");
    }

    // 手で作った帳票と二重になるかもしれないときは、作らずに止める。
    // 人が確かめて「それでも作る」を選んだ帳票（今回、または前回の途中で失敗した分）だけ先へ進む。
    let duplicateRecord: Record<string, unknown> = { suspected_duplicates: null };

    if (action === "create" && suspects.length > 0) {
      if (!context.acknowledgeExisting && !row.duplicate_acknowledged_at) {
        const message = describeSuspectedDuplicates(suspects);

        await finish({ state: previousState, suspected_duplicates: suspects, last_error: message });

        return { ...base, action: "duplicate_suspected", message };
      }

      duplicateRecord = {
        suspected_duplicates: suspects,
        duplicate_acknowledged_at: row.duplicate_acknowledged_at ?? new Date().toISOString(),
        ...(row.duplicate_acknowledged_at ? {} : { duplicate_acknowledged_by_name: context.actorName }),
      };

      // freeeに作る前に記録する。途中で失敗しても、誰が確かめたかが残る。
      const { error } = await supabase
        .from("billing_documents")
        .update(duplicateRecord)
        .eq("id", row.id)
        .eq("attempt_token", attemptToken);

      if (error) {
        throw new Error(`二重の確認の記録を保存できませんでした: ${error.message}`);
      }
    }

    let current = remote;
    let updatedAfterSent = false;

    if (action === "create") {
      current = await api.createDocument(endpoint, request.payload);

      // 検算より先にfreeeの帳票IDを記録する。この後で失敗しても、次の実行で同じ帳票を更新できる。
      const { error } = await supabase
        .from("billing_documents")
        .update({ freee_document_id: current.id, freee_document_number: current.number, freee_report_url: current.reportUrl })
        .eq("id", row.id)
        .eq("attempt_token", attemptToken);

      if (error) {
        throw new Error(`作成した帳票のIDを記録できませんでした（freeeの帳票番号 ${current.number}）: ${error.message}`);
      }
    } else if (action === "update" && remote) {
      updatedAfterSent = remote.sendingStatus === "sent";
      current = await api.updateDocument(endpoint, remote.id, request.payload);
    }

    if (!current) {
      throw new Error("freeeの帳票を確認できませんでした。");
    }

    const result = {
      ...base,
      freeeNumber: current.number,
      freeeUrl: current.reportUrl,
      updatedAfterSent,
    };
    const common = {
      freee_document_id: current.id,
      freee_document_number: current.number,
      freee_report_url: current.reportUrl,
      freee_sending_status: current.sendingStatus,
      freee_cancel_status: current.cancelStatus,
      superseded,
      ...(action === "create" ? duplicateRecord : {}),
      ...(updatedAfterSent ? { updated_after_sent_at: new Date().toISOString() } : {}),
    };

    // freeeが計算した金額と、アプリの計算が一致するかを確かめる。
    if (
      current.amountExcludingTax !== document.amountExcludingTax ||
      current.totalAmount !== document.totalAmount
    ) {
      const message = `freeeの金額（税抜 ${current.amountExcludingTax}円・合計 ${current.totalAmount}円）が、アプリの計算（税抜 ${document.amountExcludingTax}円・合計 ${document.totalAmount}円）と一致しません。送付せずに内容を確認してください。`;

      await finish({ ...common, state: "error", last_error: message });

      return { ...result, action: "mismatch", message };
    }

    await finish({
      ...common,
      state: "synced",
      synced_fingerprint: fingerprint,
      synced_payload: request.payload,
      synced_totals: {
        amountExcludingTax: document.amountExcludingTax,
        taxAmount: document.taxAmount,
        totalAmount: document.totalAmount,
      },
      synced_at: new Date().toISOString(),
      last_error: null,
    });

    return {
      ...result,
      action,
      message:
        action === "create"
          ? "freeeに作成しました。"
          : action === "update"
            ? updatedAfterSent
              ? "送付済みの帳票を更新しました。取引先へ送り直してください。"
              : "freeeの帳票を更新しました。"
            : "前回から変更はありません。",
    };
  } catch (error) {
    const message = errorMessage(error);

    try {
      await finish({ state: previousState === "none" ? "error" : previousState, last_error: message.slice(0, 1000) });
    } catch {
      // 記録の保存にも失敗した場合は、処理中の印が5分後に無効になるのを待つ。
    }

    return { ...base, action: "failed", message };
  }
}

async function ensureRow(supabase: SupabaseClient, month: string, target: SyncTarget): Promise<DocumentRow> {
  const read = async () => {
    let query = supabase
      .from("billing_documents")
      .select(DOCUMENT_COLUMNS)
      .eq("month", month)
      .eq("kind", target.kind)
      .eq("billing_partner_id", target.billingPartnerId);

    query = target.clientId ? query.eq("client_id", target.clientId) : query.is("client_id", null);

    const { data, error } = await query.maybeSingle();

    if (error) {
      throw new Error(`帳票の記録を読めませんでした: ${error.message}`);
    }

    return data as DocumentRow | null;
  };
  const existing = await read();

  if (existing) {
    return existing;
  }

  const { error } = await supabase.from("billing_documents").insert({
    month,
    kind: target.kind,
    billing_partner_id: target.billingPartnerId,
    client_id: target.clientId,
  });

  // 同時に別の処理が作った場合（一意制約の違反）は、作られた行を読み直す。
  if (error && error.code !== "23505") {
    throw new Error(`帳票の記録を作れませんでした: ${error.message}`);
  }

  const created = await read();

  if (!created) {
    throw new Error("帳票の記録を作れませんでした。");
  }

  return created;
}
