import { readMonthlyBillingInput } from "@/lib/billing/read";
import { billingDocumentKey, dateOverrideOfRow, fingerprintBillingDocument } from "@/lib/billing/sync";
import { buildMonthlyBilling, type BillingDocumentKind } from "@/lib/monthly-billing";
import type { createServerSupabaseClient } from "@/lib/supabase/server";

// freeeに作成したあとで中身が変わった帳票を探す（遅れて届いた返品や、あとから直した受注の検知）。
// DBを読んで計算するだけで、freeeは呼ばない。

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>;

export type DriftedDocument = {
  month: string;
  kind: BillingDocumentKind;
  partnerName: string;
  freeeNumber: string;
  /** 今の計算では作成を止める状態になっている（マイナスなど）。 */
  nowBlocked: boolean;
  /** 今の計算では不要になっている。 */
  noLongerNeeded: boolean;
};

export async function findDriftedDocuments(supabase: SupabaseClient, month: string): Promise<DriftedDocument[]> {
  const { data: rows, error } = await supabase
    .from("billing_documents")
    .select(
      "kind, billing_partner_id, client_id, freee_document_number, synced_fingerprint, document_date_override, payment_date_override",
    )
    .eq("month", month)
    .eq("state", "synced");

  if (error) {
    throw new Error(`帳票の記録を読めませんでした: ${error.message}`);
  }

  if (!rows || rows.length === 0) {
    return [];
  }

  const input = await readMonthlyBillingInput(supabase, month);
  const billing = buildMonthlyBilling(input);
  const partners = new Map(input.partners.map((partner) => [partner.id, partner]));
  const documents = new Map(billing.documents.map((document) => [billingDocumentKey(document), document]));
  const drifted: DriftedDocument[] = [];

  for (const row of rows as {
    kind: BillingDocumentKind;
    billing_partner_id: string;
    client_id: string | null;
    freee_document_number: string | null;
    synced_fingerprint: string | null;
    document_date_override: string | null;
    payment_date_override: string | null;
  }[]) {
    const key = billingDocumentKey({
      kind: row.kind,
      billingPartnerId: row.billing_partner_id,
      clientId: row.client_id,
    });
    const document = documents.get(key);
    const partner = partners.get(row.billing_partner_id);
    const base = {
      month,
      kind: row.kind,
      partnerName: document?.partnerName ?? partner?.name ?? "",
      freeeNumber: row.freee_document_number ?? "",
    };

    if (!document) {
      drifted.push({ ...base, nowBlocked: false, noLongerNeeded: true });
      continue;
    }

    if (document.blocked) {
      drifted.push({ ...base, nowBlocked: true, noLongerNeeded: false });
      continue;
    }

    const fingerprint = partner ? fingerprintBillingDocument(document, partner, dateOverrideOfRow(row)) : null;

    if (fingerprint && fingerprint !== row.synced_fingerprint) {
      drifted.push({ ...base, nowBlocked: false, noLongerNeeded: false });
    }
  }

  return drifted;
}
