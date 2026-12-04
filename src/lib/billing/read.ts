import { addMonths, lastDayOfMonth } from "@/lib/business-days";
import type {
  BillingClient,
  BillingPartner,
  BillingReturnLine,
  BillingSaleLine,
  BillingSupplier,
  BillingSupplierMode,
  BillingUnshippedOrder,
  MonthlyBillingInput,
} from "@/lib/monthly-billing";
import type { createServerSupabaseClient } from "@/lib/supabase/server";

// 月次の請求計算に使うデータをDBから読む。
//
// 既存の画面用の読み取り（read-order-data.ts）は受注を全件まとめて読むため、件数が増えると
// 取得上限で古い受注が黙って欠ける。請求では欠けが金額の誤りになるので、対象月だけを
// ページに分けて読み、DBが返す総件数と読めた件数が一致することを確かめる。

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>;

const PAGE_SIZE = 500;
const IN_FILTER_CHUNK = 200;

type OrderLineRow = {
  line_no: number;
  jan: string;
  qty: number;
  unit_price_snapshot: number | string | null;
  tax_rate_snapshot: number | string | null;
  retail_price_snapshot: number | string | null;
  fbp_fee_rate_snapshot: number | string | null;
};

type ShippedOrderRow = {
  id: string;
  client_id: string;
  supplier_id: string;
  order_no: string;
  arrival_due_date: string | null;
  order_lines: OrderLineRow[] | null;
};

type UnshippedOrderRow = {
  id: string;
  client_id: string;
  supplier_id: string;
  order_no: string;
};

type ReturnLineRow = {
  client_id: string;
  line_no: number;
  jan: string;
  qty: number;
  unit_price: number | string;
  tax_rate_snapshot: number | string;
  retail_price_snapshot: number | string;
  fbp_fee_rate_snapshot: number | string;
  master_wholesale_price_snapshot: number | string | null;
};

type ReturnRow = {
  id: string;
  billing_partner_id: string;
  slip_no: string;
  slip_date: string;
  return_lines: ReturnLineRow[] | null;
};

export function assertMonth(month: string) {
  if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error(`対象月は YYYY-MM の形式で指定してください: ${month}`);
  }
}

/** 対象月の請求計算に必要なデータをまとめて読む。読み取りに失敗したら例外を投げる。 */
export async function readMonthlyBillingInput(
  supabase: SupabaseClient,
  month: string,
): Promise<MonthlyBillingInput> {
  assertMonth(month);

  const [clients, suppliers, partners, shippedOrders, unshippedOrders, returnRows] = await Promise.all([
    readBillingClients(supabase),
    readBillingSuppliers(supabase),
    readBillingPartners(supabase),
    readShippedOrders(supabase, month),
    readUnshippedOrders(supabase, month),
    readReturns(supabase, month),
  ]);

  const productNames = await readProductNames(supabase, [
    ...shippedOrders.flatMap((order) =>
      (order.order_lines ?? []).map((line) => ({ clientId: order.client_id, jan: line.jan })),
    ),
    ...returnRows.flatMap((returned) =>
      (returned.return_lines ?? []).map((line) => ({ clientId: line.client_id, jan: line.jan })),
    ),
  ]);
  const nameOf = (clientId: string, jan: string) => productNames.get(`${clientId}:${jan}`) ?? jan;

  const sales: BillingSaleLine[] = shippedOrders.flatMap((order) =>
    (order.order_lines ?? []).map((line) => ({
      clientId: order.client_id,
      supplierId: order.supplier_id,
      orderNo: order.order_no,
      arrivalDate: order.arrival_due_date ?? "",
      lineNo: line.line_no,
      jan: line.jan,
      productName: nameOf(order.client_id, line.jan),
      qty: line.qty,
      unitPrice: toNullableNumber(line.unit_price_snapshot),
      taxRate: toNullableNumber(line.tax_rate_snapshot),
      retailPrice: toNullableNumber(line.retail_price_snapshot),
      fbpFeeRate: toNullableNumber(line.fbp_fee_rate_snapshot),
    })),
  );

  const returns: BillingReturnLine[] = returnRows.flatMap((returned) =>
    (returned.return_lines ?? []).map((line) => ({
      billingPartnerId: returned.billing_partner_id,
      clientId: line.client_id,
      slipNo: returned.slip_no,
      slipDate: returned.slip_date,
      lineNo: line.line_no,
      jan: line.jan,
      productName: nameOf(line.client_id, line.jan),
      qty: line.qty,
      unitPrice: Number(line.unit_price),
      taxRate: Number(line.tax_rate_snapshot),
      retailPrice: Number(line.retail_price_snapshot),
      fbpFeeRate: Number(line.fbp_fee_rate_snapshot),
      masterWholesalePrice: toNullableNumber(line.master_wholesale_price_snapshot),
    })),
  );

  const unshipped: BillingUnshippedOrder[] = unshippedOrders.map((order) => ({
    clientId: order.client_id,
    supplierId: order.supplier_id,
    orderNo: order.order_no,
  }));

  return { month, clients, suppliers, partners, sales, returns, unshippedOrders: unshipped };
}

export async function readBillingClients(supabase: SupabaseClient): Promise<BillingClient[]> {
  const rows = await readAllPages<{
    id: string;
    name: string;
    billing_partner_id: string | null;
    minimum_fee_start_month: string | null;
    minimum_fee_end_month: string | null;
    contract_end_month?: string | null;
  }>("クライアント", (from, to) =>
    supabase
      .from("clients")
      // 列を名前で指定しない。契約終了月の列がまだ無いDBでも、読み取りが失敗しないようにするため。
      .select("*", { count: "exact" })
      .order("id")
      .range(from, to),
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    billingPartnerId: row.billing_partner_id,
    minimumFeeStartMonth: row.minimum_fee_start_month,
    minimumFeeEndMonth: row.minimum_fee_end_month,
    contractEndMonth: row.contract_end_month ?? null,
  }));
}

export async function readBillingSuppliers(supabase: SupabaseClient): Promise<BillingSupplier[]> {
  const rows = await readAllPages<{
    id: string;
    client_id: string;
    name: string;
    billing_partner_id: string | null;
    billing_mode: string | null;
  }>("卸先", (from, to) =>
    supabase
      .from("suppliers")
      .select("id, client_id, name, billing_partner_id, billing_mode", { count: "exact" })
      .order("id")
      .range(from, to),
  );

  return rows.map((row) => ({
    id: row.id,
    clientId: row.client_id,
    name: row.name,
    billingPartnerId: row.billing_partner_id,
    billingMode: toSupplierMode(row.billing_mode),
  }));
}

export async function readBillingPartners(supabase: SupabaseClient): Promise<BillingPartner[]> {
  const rows = await readAllPages<{
    id: string;
    kind: "wholesaler" | "maker";
    name: string;
    freee_partner_id: number | string | null;
    payment_month_offset: number | null;
    payment_day: number | null;
  }>("請求先", (from, to) =>
    supabase
      .from("billing_partners")
      .select("id, kind, name, freee_partner_id, payment_month_offset, payment_day", { count: "exact" })
      .order("id")
      .range(from, to),
  );

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    freeePartnerId: toNullableNumber(row.freee_partner_id),
    paymentMonthOffset: row.payment_month_offset,
    paymentDay: row.payment_day,
  }));
}

function readShippedOrders(supabase: SupabaseClient, month: string) {
  return readAllPages<ShippedOrderRow>("発送済み受注", (from, to) =>
    supabase
      .from("orders")
      .select(
        `
        id,
        client_id,
        supplier_id,
        order_no,
        arrival_due_date,
        order_lines (
          line_no,
          jan,
          qty,
          unit_price_snapshot,
          tax_rate_snapshot,
          retail_price_snapshot,
          fbp_fee_rate_snapshot
        )
      `,
        { count: "exact" },
      )
      .eq("status", "shipped")
      .gte("arrival_due_date", `${month}-01`)
      .lte("arrival_due_date", lastDayOfMonth(month))
      .order("id")
      .range(from, to),
  );
}

function readUnshippedOrders(supabase: SupabaseClient, month: string) {
  return readAllPages<UnshippedOrderRow>("未発送の受注", (from, to) =>
    supabase
      .from("orders")
      .select("id, client_id, supplier_id, order_no", { count: "exact" })
      .neq("status", "shipped")
      .gte("arrival_due_date", `${month}-01`)
      .lte("arrival_due_date", lastDayOfMonth(month))
      .order("id")
      .range(from, to),
  );
}

function readReturns(supabase: SupabaseClient, month: string) {
  return readAllPages<ReturnRow>("返品", (from, to) =>
    supabase
      .from("returns")
      .select(
        `
        id,
        billing_partner_id,
        slip_no,
        slip_date,
        return_lines (
          client_id,
          line_no,
          jan,
          qty,
          unit_price,
          tax_rate_snapshot,
          retail_price_snapshot,
          fbp_fee_rate_snapshot,
          master_wholesale_price_snapshot
        )
      `,
        { count: "exact" },
      )
      .gte("slip_date", `${month}-01`)
      .lt("slip_date", `${addMonths(month, 1)}-01`)
      .order("id")
      .range(from, to),
  );
}

/** 帳票の摘要に使う商品名を、必要なJANの分だけ読む。 */
async function readProductNames(
  supabase: SupabaseClient,
  keys: { clientId: string; jan: string }[],
) {
  const names = new Map<string, string>();
  const wanted = new Set(keys.map((key) => `${key.clientId}:${key.jan}`));
  const jans = [...new Set(keys.map((key) => key.jan))];

  for (let index = 0; index < jans.length; index += IN_FILTER_CHUNK) {
    const chunk = jans.slice(index, index + IN_FILTER_CHUNK);
    const rows = await readAllPages<{ client_id: string; jan: string; name: string }>(
      "商品名",
      (from, to) =>
        supabase
          .from("products")
          .select("client_id, jan, name", { count: "exact" })
          .in("jan", chunk)
          .order("client_id")
          .order("jan")
          .range(from, to),
    );

    for (const row of rows) {
      const key = `${row.client_id}:${row.jan}`;

      if (wanted.has(key)) {
        names.set(key, row.name);
      }
    }
  }

  return names;
}

type PageResult = {
  data: unknown;
  count: number | null;
  error: { message: string } | null;
};

/**
 * ページに分けて最後まで読む。DBが返す総件数と読めた件数が合わなければ例外にする
 * （取得上限などで一部しか読めていないのに、少ない金額で帳票を作ってしまうのを防ぐ）。
 */
async function readAllPages<T>(
  label: string,
  fetchPage: (from: number, to: number) => PromiseLike<PageResult>,
): Promise<T[]> {
  const rows: T[] = [];
  let expected: number | null = null;

  for (;;) {
    const { data, count, error } = await fetchPage(rows.length, rows.length + PAGE_SIZE - 1);

    if (error) {
      throw new Error(`${label}の読み取りに失敗しました: ${error.message}`);
    }

    const page = (data ?? []) as T[];

    if (expected === null) {
      expected = count;
    }

    rows.push(...page);

    if (page.length === 0 || (expected !== null && rows.length >= expected)) {
      break;
    }
  }

  if (expected !== null && rows.length !== expected) {
    throw new Error(
      `${label}を最後まで読めませんでした（${expected}件のうち${rows.length}件）。時間をおいてやり直してください。`,
    );
  }

  return rows;
}

function toNullableNumber(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : null;
}

function toSupplierMode(value: string | null): BillingSupplierMode {
  return value === "invoice" || value === "excluded" ? value : "unset";
}
