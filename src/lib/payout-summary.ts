import type { Order, Product } from "@/lib/types";

// 「月次振り込み」画面の集計。画面（order-workbench.tsx）にあった処理を計算を変えずに移したもの。
// 画面の数字の定義そのものなので、ここの式を変えるときは payout-summary.test.ts も合わせて見直す。

export type PayoutLineRow = {
  order: Order;
  line: Order["lines"][number];
  product?: Product;
  retailPrice: number | null;
  payoutRate: number | null;
  fbpFeeRate: number;
  payoutAmount: number | null;
};

export type PayoutSummary = {
  wholesaleTotal: number;
  fbpFeeTotal: number;
  payoutTotal: number;
  qtyTotal: number;
  issueCount: number;
};

export function normalizeMonthValue(value: string) {
  const normalized = value.replaceAll("/", "-");

  return normalized.slice(0, 7);
}

export function isOrderArrivalInMonth(order: Order, month: string) {
  if (!month || !order.arrivalDueDate) {
    return false;
  }

  return normalizeMonthValue(order.arrivalDueDate) === month;
}

export function buildPayoutLineRows(
  orders: Order[],
  products: Product[],
  month: string,
): PayoutLineRow[] {
  return orders
    .filter((order) => order.status === "shipped" && isOrderArrivalInMonth(order, month))
    .flatMap((order) =>
      order.lines.map((line) => {
        const product = products.find(
          (candidate) => candidate.clientId === order.clientId && candidate.jan === line.jan,
        );

        return {
          order,
          line,
          product,
          retailPrice: line.retailPriceSnapshot,
          payoutRate: line.payoutRateSnapshot,
          fbpFeeRate: line.fbpFeeRateSnapshot ?? 0.08,
          payoutAmount: line.payoutAmount,
        };
      }),
    )
    .sort((a, b) => {
      const dateCompare = a.order.arrivalDueDate.localeCompare(b.order.arrivalDueDate);

      if (dateCompare !== 0) {
        return dateCompare;
      }

      return a.order.orderNo.localeCompare(b.order.orderNo, "ja");
    });
}

export function calculatePayoutWholesaleTotal(rows: PayoutLineRow[]) {
  return rows.reduce((total, row) => {
    const wholesalePrice = row.line.unitPriceSnapshot ?? row.product?.wholesalePrice ?? null;

    if (wholesalePrice === null) {
      return total;
    }

    return total + Math.floor(wholesalePrice * row.line.qty);
  }, 0);
}

export function calculatePayoutFbpFeeTotal(rows: PayoutLineRow[]) {
  const total = rows.reduce((sum, row) => {
    if (row.retailPrice === null) {
      return sum;
    }

    return sum + row.retailPrice * row.line.qty * row.fbpFeeRate;
  }, 0);

  return Math.round(total);
}

export function summarizePayoutLines(rows: PayoutLineRow[]): PayoutSummary {
  const wholesaleTotal = calculatePayoutWholesaleTotal(rows);
  const fbpFeeTotal = calculatePayoutFbpFeeTotal(rows);

  return {
    wholesaleTotal,
    fbpFeeTotal,
    payoutTotal: wholesaleTotal - fbpFeeTotal,
    qtyTotal: rows.reduce((total, row) => total + row.line.qty, 0),
    issueCount: rows.filter((row) => row.payoutAmount === null).length,
  };
}
