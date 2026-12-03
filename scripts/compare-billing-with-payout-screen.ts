// 「月次振り込み」画面の計算（payout-summary.ts）と、請求用の計算（monthly-billing.ts）が
// 実データの全メーカー×全月で一致するかを確かめる。DBは読むだけで、何も書き込まない。
//
// 使い方:
//   node --env-file=.env.local --import tsx scripts/compare-billing-with-payout-screen.ts
//
// 詳細は backups/billing-comparison.json に書き出す（backups/ は Git 管理外）。

import { mkdirSync, writeFileSync } from "node:fs";
import { summarizeClientMonth, type BillingSaleLine } from "@/lib/monthly-billing";
import { buildPayoutLineRows, normalizeMonthValue, summarizePayoutLines } from "@/lib/payout-summary";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import type { Order } from "@/lib/types";

const PAGE_SIZE = 500;

type LineRow = {
  id: string;
  line_no: number;
  jan: string;
  qty: number;
  unit_price_snapshot: number | string | null;
  tax_rate_snapshot: number | string | null;
  amount: number | string | null;
  retail_price_snapshot: number | string | null;
  payout_rate_snapshot: number | string | null;
  fbp_fee_rate_snapshot: number | string | null;
  payout_amount: number | string | null;
};

type OrderRow = {
  id: string;
  client_id: string;
  supplier_id: string;
  order_no: string;
  order_date: string;
  arrival_due_date: string | null;
  order_lines: LineRow[] | null;
};

function toNumber(value: number | string | null) {
  return value === null ? null : Number(value);
}

async function readAllShippedOrders() {
  const supabase = createServerSupabaseClient();
  const rows: OrderRow[] = [];
  let expected: number | null = null;

  for (;;) {
    const { data, count, error } = await supabase
      .from("orders")
      .select(
        `
        id, client_id, supplier_id, order_no, order_date, arrival_due_date,
        order_lines (
          id, line_no, jan, qty, unit_price_snapshot, tax_rate_snapshot, amount,
          retail_price_snapshot, payout_rate_snapshot, fbp_fee_rate_snapshot, payout_amount
        )
      `,
        { count: "exact" },
      )
      .eq("status", "shipped")
      .order("id")
      .range(rows.length, rows.length + PAGE_SIZE - 1);

    if (error) {
      throw new Error(`受注の読み取りに失敗しました: ${error.message}`);
    }

    expected ??= count;
    rows.push(...((data ?? []) as OrderRow[]));

    if (!data || data.length === 0 || (expected !== null && rows.length >= expected)) {
      break;
    }
  }

  if (expected !== null && rows.length !== expected) {
    throw new Error(`受注を最後まで読めませんでした（${expected}件のうち${rows.length}件）。`);
  }

  return rows;
}

function toOrder(row: OrderRow): Order {
  return {
    id: row.id,
    clientId: row.client_id,
    supplierId: row.supplier_id,
    orderNo: row.order_no,
    orderDate: row.order_date,
    arrivalDueDate: row.arrival_due_date ?? "",
    deliveryDueDate: "",
    shipToName: "",
    shipToCenter: "",
    shipToAddress: "",
    shipToTel: "",
    warehouse: "",
    status: "shipped",
    sourceFile: "",
    importedAt: "",
    storeName: "",
    needsReview: false,
    reviewReasons: [],
    lines: (row.order_lines ?? []).map((line) => ({
      id: line.id,
      lineNo: line.line_no,
      jan: line.jan,
      qty: line.qty,
      unitPriceSnapshot: toNumber(line.unit_price_snapshot),
      taxRateSnapshot: toNumber(line.tax_rate_snapshot),
      amount: toNumber(line.amount),
      retailPriceSnapshot: toNumber(line.retail_price_snapshot),
      payoutRateSnapshot: toNumber(line.payout_rate_snapshot),
      fbpFeeRateSnapshot: toNumber(line.fbp_fee_rate_snapshot),
      payoutAmount: toNumber(line.payout_amount),
      memo: "",
    })),
  };
}

function toSales(order: Order): BillingSaleLine[] {
  return order.lines.map((line) => ({
    clientId: order.clientId,
    supplierId: order.supplierId,
    orderNo: order.orderNo,
    arrivalDate: order.arrivalDueDate,
    lineNo: line.lineNo,
    jan: line.jan,
    productName: "",
    qty: line.qty,
    unitPrice: line.unitPriceSnapshot,
    taxRate: line.taxRateSnapshot,
    retailPrice: line.retailPriceSnapshot,
    fbpFeeRate: line.fbpFeeRateSnapshot,
  }));
}

async function main() {
  const orders = (await readAllShippedOrders()).map(toOrder);
  const groups = new Map<string, Order[]>();
  let noArrivalDate = 0;

  for (const order of orders) {
    if (!order.arrivalDueDate) {
      noArrivalDate += 1;
      continue;
    }

    const key = `${order.clientId}|${normalizeMonthValue(order.arrivalDueDate)}`;
    const list = groups.get(key);

    if (list) {
      list.push(order);
    } else {
      groups.set(key, [order]);
    }
  }

  const details = [];
  let mismatches = 0;
  let missingSnapshotLines = 0;
  let maxLinesPerSupplierMonth = 0;
  const taxRates = new Map<string, number>();
  const linesPerSupplierMonth = new Map<string, number>();

  for (const [key, groupOrders] of [...groups.entries()].sort()) {
    const [clientId, month] = key.split("|");
    const screen = summarizePayoutLines(buildPayoutLineRows(groupOrders, [], month));
    const sales = groupOrders.flatMap(toSales);
    const billing = summarizeClientMonth({ clientId, sales, returns: [], minimumFeeApplies: false });
    const missing = sales.filter(
      (sale) =>
        sale.unitPrice === null ||
        sale.retailPrice === null ||
        sale.fbpFeeRate === null ||
        sale.taxRate === null,
    ).length;
    const same =
      screen.wholesaleTotal === billing.salesWholesale &&
      screen.fbpFeeTotal === billing.feeTotal &&
      screen.payoutTotal === billing.payoutTotal;

    for (const sale of sales) {
      const rateKey = String(sale.taxRate);

      taxRates.set(rateKey, (taxRates.get(rateKey) ?? 0) + 1);

      const supplierKey = `${sale.supplierId}|${month}`;

      linesPerSupplierMonth.set(supplierKey, (linesPerSupplierMonth.get(supplierKey) ?? 0) + 1);
    }

    missingSnapshotLines += missing;

    if (!same) {
      mismatches += 1;
    }

    details.push({ clientId, month, orders: groupOrders.length, lines: sales.length, missing, same, screen, billing });
  }

  for (const count of linesPerSupplierMonth.values()) {
    maxLinesPerSupplierMonth = Math.max(maxLinesPerSupplierMonth, count);
  }

  mkdirSync("backups", { recursive: true });
  writeFileSync("backups/billing-comparison.json", JSON.stringify(details, null, 2));

  console.log(`発送済み受注: ${orders.length}件（到着指定日なし: ${noArrivalDate}件）`);
  console.log(`メーカー×月の組み合わせ: ${groups.size}件`);
  console.log(`画面の計算と請求用の計算が一致しない組み合わせ: ${mismatches}件`);
  console.log(`控え（下代・上代・手数料率・税率）が欠けた明細: ${missingSnapshotLines}行`);
  console.log(`卸先×月の明細行数の最大: ${maxLinesPerSupplierMonth}行`);
  console.log(
    `税率ごとの明細行数: ${[...taxRates.entries()].map(([rate, count]) => `${rate}=${count}`).join(", ")}`,
  );
  console.log("詳細: backups/billing-comparison.json");

  if (mismatches > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
