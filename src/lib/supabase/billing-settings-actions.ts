"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { readBillingClients, readBillingSuppliers } from "@/lib/billing/read";
import {
  BILLING_MIGRATION_HINT,
  type BillingActionResult,
  type BillingPartnerSetting,
  type BillingSettingsData,
  type FreeePartnerOption,
} from "@/lib/billing/types";
import { jstCurrentMonth } from "@/lib/business-days";
import { isClientEnded } from "@/lib/client-contract";
import { listFreeePartners } from "@/lib/freee/client";
import { missingFreeeVariables } from "@/lib/freee/config";
import { requirePermission } from "@/lib/supabase/auth-actions";
import { createServerSupabaseClient, hasSupabaseServerEnv } from "./server";

// 「請求・発注」の設定（freeeの宛先、卸先・メーカーとの紐づけ、入金期日、最低手数料の適用月、休業日）。

const monthSchema = z
  .string()
  .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/)
  .nullable();

const partnerSchema = z.object({
  id: z.string().min(1).optional(),
  kind: z.enum(["wholesaler", "maker"]),
  name: z.string().trim().min(1).max(200),
  freeePartnerId: z.number().int().positive().nullable(),
  paymentMonthOffset: z.number().int().min(0).max(12).nullable(),
  paymentDay: z.number().int().min(1).max(31).nullable(),
  returnSlipFormat: z.enum(["oyama"]).nullable(),
  autoCreateEnabled: z.boolean(),
});

const supplierBillingSchema = z.object({
  supplierId: z.string().min(1),
  billingPartnerId: z.string().min(1).nullable(),
  billingMode: z.enum(["unset", "invoice", "excluded"]),
});

const clientBillingSchema = z
  .object({
    clientId: z.string().min(1),
    billingPartnerId: z.string().min(1).nullable(),
    minimumFeeStartMonth: monthSchema,
    minimumFeeEndMonth: monthSchema,
  })
  .refine(
    (value) =>
      !value.minimumFeeStartMonth ||
      !value.minimumFeeEndMonth ||
      value.minimumFeeStartMonth <= value.minimumFeeEndMonth,
  );

const clientFreeePartnerSchema = z.object({
  clientId: z.string().min(1),
  freeePartnerId: z.number().int().positive().nullable(),
  freeePartnerName: z.string().trim().max(200),
});

const holidaySchema = z.object({
  date: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
  name: z.string().trim().max(100),
});

type PartnerRow = {
  id: string;
  kind: "wholesaler" | "maker";
  name: string;
  freee_partner_id: number | string | null;
  payment_month_offset: number | null;
  payment_day: number | null;
  return_slip_format: "oyama" | null;
  auto_create_enabled: boolean;
};

const PARTNER_COLUMNS =
  "id, kind, name, freee_partner_id, payment_month_offset, payment_day, return_slip_format, auto_create_enabled";

export async function readBillingSettings(): Promise<BillingActionResult<BillingSettingsData>> {
  const access = await requirePermission("billing", "view");
  if (!access.ok) {
    return access;
  }

  if (!hasSupabaseServerEnv()) {
    return { ok: false, message: "Supabase環境変数が未設定のため、請求の設定を読めません。" };
  }

  const supabase = createServerSupabaseClient();

  try {
    const [allClients, allSuppliers, partnersResult, holidaysResult] = await Promise.all([
      readBillingClients(supabase),
      readBillingSuppliers(supabase),
      supabase.from("billing_partners").select(PARTNER_COLUMNS).order("kind").order("name"),
      supabase.from("company_holidays").select("holiday_date, name").order("holiday_date"),
    ]);

    if (partnersResult.error) {
      throw new Error(partnersResult.error.message);
    }
    if (holidaysResult.error) {
      throw new Error(holidaysResult.error.message);
    }

    // 契約が終了したクライアントは、設定の行に出さない（設定そのものは消さない）。
    const currentMonth = jstCurrentMonth();
    const clients = allClients.filter(
      (client) => !isClientEnded({ contractEndMonth: client.contractEndMonth ?? null }, currentMonth),
    );
    const clientNames = new Map(clients.map((client) => [client.id, client.name]));
    const suppliers = allSuppliers.filter((supplier) => clientNames.has(supplier.clientId));

    return {
      ok: true,
      data: {
        clients: [...clients].sort((a, b) => a.name.localeCompare(b.name, "ja")),
        suppliers: suppliers
          .map((supplier) => ({
            id: supplier.id,
            clientId: supplier.clientId,
            clientName: clientNames.get(supplier.clientId) ?? "",
            name: supplier.name,
            billingPartnerId: supplier.billingPartnerId,
            billingMode: supplier.billingMode,
          }))
          .sort(
            (a, b) =>
              a.name.localeCompare(b.name, "ja") || a.clientName.localeCompare(b.clientName, "ja"),
          ),
        partners: ((partnersResult.data ?? []) as PartnerRow[]).map(mapPartner),
        holidays: ((holidaysResult.data ?? []) as { holiday_date: string; name: string }[]).map((row) => ({
          date: row.holiday_date,
          name: row.name,
        })),
      },
    };
  } catch (error) {
    return { ok: false, message: describeBillingError("請求の設定を読めませんでした", error) };
  }
}

/**
 * freeeの取引先の一覧。設定画面で、宛先を番号ではなく名前で選ぶために使う。
 * freeeにつながっていないときは、理由を返す（画面は登録済みの宛先だけで動く）。
 */
export async function readFreeePartners(): Promise<BillingActionResult<FreeePartnerOption[]>> {
  const access = await requirePermission("billing", "view");
  if (!access.ok) {
    return access;
  }

  if (missingFreeeVariables().length > 0) {
    return { ok: false, message: "freee連携の設定がまだ済んでいないため、取引先の一覧を読めません。" };
  }

  try {
    return { ok: true, data: await listFreeePartners(createServerSupabaseClient()) };
  } catch (error) {
    return { ok: false, message: describeBillingError("freeeの取引先を読めませんでした", error) };
  }
}

/**
 * メーカーの発注書・最低保証金の宛先を、freeeの取引先で直接決める。
 * メーカー用の宛先がまだ無ければ作り、あればそれを使う。null なら宛先を外す。
 */
export async function setClientFreeePartner(
  params: z.input<typeof clientFreeePartnerSchema>,
): Promise<BillingActionResult> {
  const access = await requirePermission("billing", "edit");
  if (!access.ok) {
    return access;
  }

  const parsed = clientFreeePartnerSchema.safeParse(params);
  if (!parsed.success) {
    return { ok: false, message: "メーカーの宛先を確認してください。" };
  }

  const { clientId, freeePartnerId, freeePartnerName } = parsed.data;
  const supabase = createServerSupabaseClient();
  let billingPartnerId: string | null = null;

  if (freeePartnerId !== null) {
    const existing = await supabase
      .from("billing_partners")
      .select("id")
      .eq("kind", "maker")
      .eq("freee_partner_id", freeePartnerId)
      .maybeSingle();

    if (existing.error) {
      return { ok: false, message: describeBillingError("宛先を読めませんでした", existing.error) };
    }

    if (existing.data) {
      billingPartnerId = String(existing.data.id);
    } else {
      const created = await supabase
        .from("billing_partners")
        .insert({ kind: "maker", name: freeePartnerName || `freee取引先 ${freeePartnerId}`, freee_partner_id: freeePartnerId })
        .select("id")
        .single();

      if (created.error) {
        return { ok: false, message: describeBillingError("宛先を保存できませんでした", created.error) };
      }

      billingPartnerId = String(created.data.id);
    }
  }

  const { error } = await supabase.from("clients").update({ billing_partner_id: billingPartnerId }).eq("id", clientId);

  if (error) {
    return { ok: false, message: describeBillingError("メーカーの設定を保存できませんでした", error) };
  }

  revalidatePath("/billing");

  return { ok: true, message: "メーカーの宛先を保存しました。" };
}

export async function saveBillingPartner(
  params: z.input<typeof partnerSchema>,
): Promise<BillingActionResult<BillingPartnerSetting>> {
  const access = await requirePermission("billing", "edit");
  if (!access.ok) {
    return access;
  }

  const parsed = partnerSchema.safeParse(params);
  if (!parsed.success) {
    return { ok: false, message: "宛先の取引先と入金期日を確認してください。" };
  }

  const input = parsed.data;

  if ((input.paymentMonthOffset === null) !== (input.paymentDay === null)) {
    return { ok: false, message: "入金期日を選んでください。" };
  }

  const supabase = createServerSupabaseClient();
  const values = {
    kind: input.kind,
    name: input.name,
    freee_partner_id: input.freeePartnerId,
    payment_month_offset: input.paymentMonthOffset,
    payment_day: input.paymentDay,
    return_slip_format: input.returnSlipFormat,
    auto_create_enabled: input.autoCreateEnabled,
  };
  const query = input.id
    ? supabase.from("billing_partners").update(values).eq("id", input.id)
    : supabase.from("billing_partners").insert(values);
  const { data, error } = await query.select(PARTNER_COLUMNS).single();

  if (error) {
    if (error.code === "23505") {
      return { ok: false, message: "同じ取引先の宛先が、すでに登録されています。" };
    }

    return { ok: false, message: describeBillingError("宛先を保存できませんでした", error) };
  }

  revalidatePath("/billing");

  return { ok: true, data: mapPartner(data as PartnerRow), message: "宛先を保存しました。" };
}

export async function deleteBillingPartner(partnerId: string): Promise<BillingActionResult> {
  const access = await requirePermission("billing", "delete");
  if (!access.ok) {
    return access;
  }

  if (!partnerId) {
    return { ok: false, message: "削除する宛先を指定してください。" };
  }

  const supabase = createServerSupabaseClient();
  const { error } = await supabase.from("billing_partners").delete().eq("id", partnerId);

  if (error) {
    if (error.code === "23503") {
      return {
        ok: false,
        message: "この宛先には返品や作成済みの帳票が紐づいているため、削除できません。",
      };
    }

    return { ok: false, message: describeBillingError("宛先を削除できませんでした", error) };
  }

  revalidatePath("/billing");

  return { ok: true, message: "宛先を削除しました。" };
}

export async function updateSupplierBilling(
  params: z.input<typeof supplierBillingSchema>,
): Promise<BillingActionResult> {
  const access = await requirePermission("billing", "edit");
  if (!access.ok) {
    return access;
  }

  const parsed = supplierBillingSchema.safeParse(params);
  if (!parsed.success) {
    return { ok: false, message: "卸先の請求先の設定を確認してください。" };
  }

  const { supplierId, billingMode } = parsed.data;
  // 請求先は「請求する」を選んだときだけ意味を持つ。
  const billingPartnerId = billingMode === "invoice" ? parsed.data.billingPartnerId : null;

  if (billingMode === "invoice" && !billingPartnerId) {
    return { ok: false, message: "請求する卸先には、請求先の問屋を選んでください。" };
  }

  const supabase = createServerSupabaseClient();
  const { error } = await supabase
    .from("suppliers")
    .update({ billing_partner_id: billingPartnerId, billing_mode: billingMode })
    .eq("id", supplierId);

  if (error) {
    return { ok: false, message: describeBillingError("卸先の設定を保存できませんでした", error) };
  }

  revalidatePath("/billing");

  return { ok: true, message: "卸先の設定を保存しました。" };
}

export async function updateClientBilling(
  params: z.input<typeof clientBillingSchema>,
): Promise<BillingActionResult> {
  const access = await requirePermission("billing", "edit");
  if (!access.ok) {
    return access;
  }

  const parsed = clientBillingSchema.safeParse(params);
  if (!parsed.success) {
    return {
      ok: false,
      message: "最低手数料の適用月は YYYY-MM で、開始月が終了月より後にならないよう入力してください。",
    };
  }

  const supabase = createServerSupabaseClient();
  const { error } = await supabase
    .from("clients")
    .update({
      billing_partner_id: parsed.data.billingPartnerId,
      minimum_fee_start_month: parsed.data.minimumFeeStartMonth,
      minimum_fee_end_month: parsed.data.minimumFeeEndMonth,
    })
    .eq("id", parsed.data.clientId);

  if (error) {
    return { ok: false, message: describeBillingError("メーカーの設定を保存できませんでした", error) };
  }

  revalidatePath("/billing");

  return { ok: true, message: "メーカーの設定を保存しました。" };
}

export async function saveCompanyHoliday(
  params: z.input<typeof holidaySchema>,
): Promise<BillingActionResult> {
  const access = await requirePermission("billing", "edit");
  if (!access.ok) {
    return access;
  }

  const parsed = holidaySchema.safeParse(params);
  if (!parsed.success) {
    return { ok: false, message: "休業日の日付を確認してください。" };
  }

  const supabase = createServerSupabaseClient();
  const { error } = await supabase
    .from("company_holidays")
    .upsert({ holiday_date: parsed.data.date, name: parsed.data.name }, { onConflict: "holiday_date" });

  if (error) {
    return { ok: false, message: describeBillingError("休業日を保存できませんでした", error) };
  }

  revalidatePath("/billing");

  return { ok: true, message: "休業日を保存しました。" };
}

export async function deleteCompanyHoliday(date: string): Promise<BillingActionResult> {
  const access = await requirePermission("billing", "edit");
  if (!access.ok) {
    return access;
  }

  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) {
    return { ok: false, message: "休業日の日付を確認してください。" };
  }

  const supabase = createServerSupabaseClient();
  const { error } = await supabase.from("company_holidays").delete().eq("holiday_date", date);

  if (error) {
    return { ok: false, message: describeBillingError("休業日を削除できませんでした", error) };
  }

  revalidatePath("/billing");

  return { ok: true, message: "休業日を削除しました。" };
}

function mapPartner(row: PartnerRow): BillingPartnerSetting {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    freeePartnerId: row.freee_partner_id === null ? null : Number(row.freee_partner_id),
    paymentMonthOffset: row.payment_month_offset,
    paymentDay: row.payment_day,
    returnSlipFormat: row.return_slip_format,
    autoCreateEnabled: row.auto_create_enabled,
  };
}

function describeBillingError(prefix: string, error: unknown) {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
        ? String((error as { message: unknown }).message)
        : String(error);

  // テーブルや列がまだ無い場合は、原因が分かる案内に置き換える。
  if (/schema cache|does not exist|Could not find the table/i.test(message)) {
    return BILLING_MIGRATION_HINT;
  }

  return `${prefix}: ${message}`;
}
