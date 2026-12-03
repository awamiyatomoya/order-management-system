"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { jstToday } from "@/lib/business-days";
import { BILLING_MIGRATION_HINT, type BillingActionResult } from "@/lib/billing/types";
import {
  checkReturnDraft,
  isValidJan,
  type ReturnDraft,
  type ReturnProductCandidate,
} from "@/lib/return-slip";
import { requirePermission } from "@/lib/supabase/auth-actions";
import { createServerSupabaseClient } from "./server";

// 返品（問屋の返品伝票）の登録・一覧・削除。

const BUCKET = "return-slips";

export type ReturnWholesaler = {
  id: string;
  name: string;
  returnSlipFormat: "oyama" | null;
};

export type RegisteredReturnLine = {
  lineNo: number;
  clientId: string;
  clientName: string;
  jan: string;
  productName: string;
  qty: number;
  unitPrice: number;
  amount: number;
};

export type RegisteredReturn = {
  id: string;
  billingPartnerId: string;
  partnerName: string;
  slipNo: string;
  slipDate: string;
  source: "ocr" | "manual";
  sourceFileName: string;
  sourceFilePath: string | null;
  sourcePage: number | null;
  registeredByName: string;
  createdAt: string;
  totalAmount: number;
  lines: RegisteredReturnLine[];
};

export type ReturnsScreenData = {
  wholesalers: ReturnWholesaler[];
  returns: RegisteredReturn[];
};

const registerSchema = z.object({
  billingPartnerId: z.string().min(1),
  slipNo: z.string().trim().min(1).max(100),
  slipDate: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
  source: z.enum(["ocr", "manual"]),
  sourceFileName: z.string().max(300).optional(),
  sourceFilePath: z
    .string()
    .regex(/^[A-Za-z0-9._/-]+$/)
    .max(500)
    .nullable()
    .optional(),
  sourcePage: z.number().int().min(1).nullable().optional(),
  lines: z
    .array(
      z.object({
        jan: z.string().trim(),
        qty: z.number().nullable(),
        unitPrice: z.number().nullable(),
        amount: z.number().nullable(),
        clientId: z.string().nullable(),
      }),
    )
    .min(1)
    .max(50),
});

export type RegisterReturnInput = z.input<typeof registerSchema>;

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>;

/** 返品画面の初期表示に使う、問屋の一覧と登録済みの返品（新しい順）。 */
export async function readReturnsScreenData(): Promise<BillingActionResult<ReturnsScreenData>> {
  const access = await requirePermission("returns", "view");
  if (!access.ok) {
    return access;
  }

  const supabase = createServerSupabaseClient();

  try {
    const [partnersResult, returnsResult, clientsResult] = await Promise.all([
      supabase
        .from("billing_partners")
        .select("id, name, return_slip_format")
        .eq("kind", "wholesaler")
        .order("name"),
      supabase
        .from("returns")
        .select(
          `
          id, billing_partner_id, slip_no, slip_date, source, source_file_name, source_file_path,
          source_page, registered_by_name, created_at,
          return_lines ( line_no, client_id, jan, qty, unit_price, amount )
        `,
        )
        .order("slip_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(200),
      supabase.from("clients").select("id, name"),
    ]);

    for (const result of [partnersResult, returnsResult, clientsResult]) {
      if (result.error) {
        throw new Error(result.error.message);
      }
    }

    type ReturnRow = {
      id: string;
      billing_partner_id: string;
      slip_no: string;
      slip_date: string;
      source: "ocr" | "manual";
      source_file_name: string;
      source_file_path: string | null;
      source_page: number | null;
      registered_by_name: string;
      created_at: string;
      return_lines:
        | {
            line_no: number;
            client_id: string;
            jan: string;
            qty: number;
            unit_price: number | string;
            amount: number | string;
          }[]
        | null;
    };

    const partners = (partnersResult.data ?? []) as {
      id: string;
      name: string;
      return_slip_format: "oyama" | null;
    }[];
    const rows = (returnsResult.data ?? []) as ReturnRow[];
    const clientNames = new Map(
      ((clientsResult.data ?? []) as { id: string; name: string }[]).map((client) => [client.id, client.name]),
    );
    const partnerNames = new Map(partners.map((partner) => [partner.id, partner.name]));
    const productNames = await readProductNames(
      supabase,
      rows.flatMap((row) => (row.return_lines ?? []).map((line) => line.jan)),
    );

    return {
      ok: true,
      data: {
        wholesalers: partners.map((partner) => ({
          id: partner.id,
          name: partner.name,
          returnSlipFormat: partner.return_slip_format,
        })),
        returns: rows.map((row) => {
          const lines = [...(row.return_lines ?? [])]
            .sort((a, b) => a.line_no - b.line_no)
            .map((line) => ({
              lineNo: line.line_no,
              clientId: line.client_id,
              clientName: clientNames.get(line.client_id) ?? "",
              jan: line.jan,
              productName: productNames.get(`${line.client_id}:${line.jan}`) ?? line.jan,
              qty: line.qty,
              unitPrice: Number(line.unit_price),
              amount: Number(line.amount),
            }));

          return {
            id: row.id,
            billingPartnerId: row.billing_partner_id,
            partnerName: partnerNames.get(row.billing_partner_id) ?? "",
            slipNo: row.slip_no,
            slipDate: row.slip_date,
            source: row.source,
            sourceFileName: row.source_file_name,
            sourceFilePath: row.source_file_path,
            sourcePage: row.source_page,
            registeredByName: row.registered_by_name,
            createdAt: row.created_at,
            totalAmount: lines.reduce((total, line) => total + line.amount, 0),
            lines,
          };
        }),
      },
    };
  } catch (error) {
    return { ok: false, message: describeError("返品の一覧を読めませんでした", error) };
  }
}

/** JANから商品マスタの候補を引く。確認画面で商品名・メーカー・仕切価格を見せるために使う。 */
export async function lookupReturnProducts(
  jans: string[],
): Promise<BillingActionResult<Record<string, ReturnProductCandidate[]>>> {
  const access = await requirePermission("returns", "view");
  if (!access.ok) {
    return access;
  }

  try {
    const candidates = await readProductCandidates(createServerSupabaseClient(), jans);

    return { ok: true, data: Object.fromEntries(candidates) };
  } catch (error) {
    return { ok: false, message: describeError("商品マスタを読めませんでした", error) };
  }
}

/** 返品を登録する。手入力でも自動読取でも、サーバー側でもう一度検算してから保存する。 */
export async function registerReturn(
  params: RegisterReturnInput,
): Promise<BillingActionResult<{ returnId: string; warnings: string[] }>> {
  const access = await requirePermission("returns", "create");
  if (!access.ok) {
    return access;
  }

  const parsed = registerSchema.safeParse(params);
  if (!parsed.success) {
    return { ok: false, message: "問屋、伝票番号、日付、明細を確認してください。" };
  }

  const input = parsed.data;
  const supabase = createServerSupabaseClient();

  try {
    const { data: partner, error: partnerError } = await supabase
      .from("billing_partners")
      .select("id, kind")
      .eq("id", input.billingPartnerId)
      .maybeSingle();

    if (partnerError) {
      throw new Error(partnerError.message);
    }

    if (!partner || partner.kind !== "wholesaler") {
      return { ok: false, message: "返品元の問屋を選んでください。" };
    }

    const draft: ReturnDraft = {
      slipNo: input.slipNo,
      slipDate: input.slipDate,
      lines: input.lines,
    };
    const candidates = await readProductCandidates(
      supabase,
      input.lines.map((line) => line.jan),
    );
    const check = checkReturnDraft(draft, candidates, jstToday());

    if (check.errors.length > 0) {
      return { ok: false, message: check.errors.join("\n") };
    }

    const { data: created, error: insertError } = await supabase
      .from("returns")
      .insert({
        billing_partner_id: input.billingPartnerId,
        slip_no: input.slipNo,
        slip_date: input.slipDate,
        source: input.source,
        source_file_name: input.sourceFileName ?? "",
        source_file_path: input.sourceFilePath ?? null,
        source_page: input.sourcePage ?? null,
        registered_by_name: access.user.displayName,
      })
      .select("id")
      .single();

    if (insertError) {
      if (insertError.code === "23505") {
        return {
          ok: false,
          message: `伝票番号「${input.slipNo}」は、この問屋の返品としてすでに登録されています。`,
        };
      }

      throw new Error(insertError.message);
    }

    const { error: linesError } = await supabase.from("return_lines").insert(
      check.lines.map((line, index) => ({
        return_id: created.id,
        client_id: line.product.clientId,
        line_no: index + 1,
        jan: line.jan,
        qty: line.qty,
        unit_price: line.unitPrice,
        amount: line.amount,
        tax_rate_snapshot: line.product.taxRate,
        retail_price_snapshot: line.product.retailPrice,
        fbp_fee_rate_snapshot: line.product.fbpFeeRate,
        master_wholesale_price_snapshot: line.product.wholesalePrice,
      })),
    );

    if (linesError) {
      // 明細を保存できなかったら、伝票だけが残らないよう取り消す。
      await supabase.from("returns").delete().eq("id", created.id);
      throw new Error(linesError.message);
    }

    revalidatePath("/returns");
    revalidatePath("/billing");

    return {
      ok: true,
      data: { returnId: created.id, warnings: check.warnings },
      message: `伝票番号「${input.slipNo}」の返品を登録しました。`,
    };
  } catch (error) {
    return { ok: false, message: describeError("返品を登録できませんでした", error) };
  }
}

export async function deleteReturn(returnId: string): Promise<BillingActionResult> {
  const access = await requirePermission("returns", "delete");
  if (!access.ok) {
    return access;
  }

  if (!returnId) {
    return { ok: false, message: "削除する返品を指定してください。" };
  }

  const supabase = createServerSupabaseClient();
  const { error } = await supabase.from("returns").delete().eq("id", returnId);

  if (error) {
    return { ok: false, message: describeError("返品を削除できませんでした", error) };
  }

  revalidatePath("/returns");
  revalidatePath("/billing");

  return { ok: true, message: "返品を削除しました。" };
}

/** 保存した原本（返品伝票のPDFや写真）を開くための、10分間だけ有効なURLを作る。 */
export async function createReturnSlipUrl(path: string): Promise<BillingActionResult<{ url: string }>> {
  const access = await requirePermission("returns", "view");
  if (!access.ok) {
    return access;
  }

  if (!/^[A-Za-z0-9._/-]+$/.test(path)) {
    return { ok: false, message: "原本のファイルを指定してください。" };
  }

  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 60 * 10);

  if (error || !data?.signedUrl) {
    return { ok: false, message: `原本を開けませんでした: ${error?.message ?? "URLを作れませんでした"}` };
  }

  return { ok: true, data: { url: data.signedUrl } };
}

async function readProductCandidates(supabase: SupabaseClient, jans: string[]) {
  const candidates = new Map<string, ReturnProductCandidate[]>();
  const wanted = [...new Set(jans.map((jan) => jan.trim()).filter(isValidJan))];

  if (wanted.length === 0) {
    return candidates;
  }

  const [productsResult, clientsResult] = await Promise.all([
    supabase
      .from("products")
      .select("client_id, jan, name, wholesale_price, retail_price, tax_rate")
      .in("jan", wanted),
    supabase.from("clients").select("id, name, fbp_fee_rate"),
  ]);

  if (productsResult.error) {
    throw new Error(productsResult.error.message);
  }
  if (clientsResult.error) {
    throw new Error(clientsResult.error.message);
  }

  const clients = new Map(
    ((clientsResult.data ?? []) as { id: string; name: string; fbp_fee_rate: number | string | null }[]).map(
      (client) => [client.id, client],
    ),
  );

  for (const row of (productsResult.data ?? []) as {
    client_id: string;
    jan: string;
    name: string;
    wholesale_price: number | string;
    retail_price: number | string | null;
    tax_rate: number | string;
  }[]) {
    const client = clients.get(row.client_id);

    if (!client) {
      continue;
    }

    const list = candidates.get(row.jan) ?? [];

    list.push({
      clientId: row.client_id,
      clientName: client.name,
      productName: row.name,
      wholesalePrice: Number(row.wholesale_price),
      retailPrice: row.retail_price === null ? null : Number(row.retail_price),
      taxRate: Number(row.tax_rate),
      fbpFeeRate: Number(client.fbp_fee_rate ?? 0.08),
    });
    candidates.set(row.jan, list);
  }

  return candidates;
}

async function readProductNames(supabase: SupabaseClient, jans: string[]) {
  const names = new Map<string, string>();
  const wanted = [...new Set(jans)];

  if (wanted.length === 0) {
    return names;
  }

  const { data, error } = await supabase.from("products").select("client_id, jan, name").in("jan", wanted);

  if (error) {
    throw new Error(error.message);
  }

  for (const row of (data ?? []) as { client_id: string; jan: string; name: string }[]) {
    names.set(`${row.client_id}:${row.jan}`, row.name);
  }

  return names;
}

function describeError(prefix: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);

  if (/schema cache|does not exist|Could not find the table/i.test(message)) {
    return BILLING_MIGRATION_HINT;
  }

  return `${prefix}: ${message}`;
}
