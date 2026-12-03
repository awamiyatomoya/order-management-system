import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildPayoutLineRows,
  isOrderArrivalInMonth,
  normalizeMonthValue,
  summarizePayoutLines,
} from "@/lib/payout-summary";
import type { Order, OrderLine, Product } from "@/lib/types";

// 「月次振り込み」画面の数字を固定するテスト。画面から計算を移す前の挙動をそのまま書いている。

function buildLine(overrides: Partial<OrderLine> = {}): OrderLine {
  return {
    id: "line-1",
    lineNo: 1,
    jan: "4573587783667",
    qty: 10,
    unitPriceSnapshot: 1290,
    taxRateSnapshot: 0.1,
    amount: 12900,
    retailPriceSnapshot: 2480,
    payoutRateSnapshot: 1290 / 2480,
    fbpFeeRateSnapshot: 0.08,
    payoutAmount: 10916,
    memo: "",
    ...overrides,
  };
}

function buildOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "order-1",
    clientId: "client-a",
    supplierId: "supplier-a",
    orderNo: "PO-001",
    orderDate: "2026-11-01",
    arrivalDueDate: "2026-11-10",
    deliveryDueDate: "",
    shipToName: "",
    shipToCenter: "",
    shipToAddress: "",
    shipToTel: "",
    warehouse: "",
    status: "shipped",
    sourceFile: "",
    importedAt: "2026-11-01T00:00:00Z",
    storeName: "",
    needsReview: false,
    reviewReasons: [],
    lines: [buildLine()],
    ...overrides,
  };
}

function buildProduct(overrides: Partial<Product> = {}): Product {
  return {
    jan: "4573587783667",
    clientId: "client-a",
    internalSku: "",
    cooolaCode: "",
    name: "テスト商品",
    wholesalePrice: 1290,
    taxRate: 0.1,
    retailPrice: 2480,
    payoutRate: null,
    memo: "",
    ...overrides,
  };
}

test("月の文字列はスラッシュ区切りもハイフン区切りも年月7文字に揃える", () => {
  assert.equal(normalizeMonthValue("2026-11-19"), "2026-11");
  assert.equal(normalizeMonthValue("2026/11/19"), "2026-11");
});

test("到着指定日が空の受注はどの月にも入らない", () => {
  assert.equal(isOrderArrivalInMonth(buildOrder({ arrivalDueDate: "" }), "2026-11"), false);
  assert.equal(isOrderArrivalInMonth(buildOrder(), ""), false);
  assert.equal(isOrderArrivalInMonth(buildOrder({ arrivalDueDate: "2026/11/30" }), "2026-11"), true);
});

test("発送済みで到着指定日が対象月の受注だけを集計する", () => {
  const orders = [
    buildOrder({ id: "o1", orderNo: "PO-001" }),
    buildOrder({ id: "o2", orderNo: "PO-002", status: "confirmed" }),
    buildOrder({ id: "o3", orderNo: "PO-003", arrivalDueDate: "2026-12-01" }),
    buildOrder({ id: "o4", orderNo: "PO-004", arrivalDueDate: "2026-10-31" }),
  ];

  const rows = buildPayoutLineRows(orders, [buildProduct()], "2026-11");

  assert.deepEqual(
    rows.map((row) => row.order.orderNo),
    ["PO-001"],
  );
});

test("到着指定日、発注番号の順に並べる", () => {
  const orders = [
    buildOrder({ id: "o1", orderNo: "PO-B", arrivalDueDate: "2026-11-20" }),
    buildOrder({ id: "o2", orderNo: "PO-C", arrivalDueDate: "2026-11-05" }),
    buildOrder({ id: "o3", orderNo: "PO-A", arrivalDueDate: "2026-11-20" }),
  ];

  const rows = buildPayoutLineRows(orders, [], "2026-11");

  assert.deepEqual(
    rows.map((row) => row.order.orderNo),
    ["PO-C", "PO-A", "PO-B"],
  );
});

test("下代金額は明細ごとに切り捨て、手数料は月合計で四捨五入する", () => {
  const orders = [
    buildOrder({
      lines: [
        buildLine({ id: "l1", qty: 195 }),
        buildLine({
          id: "l2",
          jan: "4580602370726",
          qty: 52,
          unitPriceSnapshot: 1502,
          retailPriceSnapshot: 2890,
          payoutRateSnapshot: 1502 / 2890,
        }),
      ],
    }),
  ];

  const summary = summarizePayoutLines(buildPayoutLineRows(orders, [], "2026-11"));

  // 下代: 195×1290 + 52×1502 = 251,550 + 78,104
  assert.equal(summary.wholesaleTotal, 329654);
  // 手数料: 2480×195×0.08 + 2890×52×0.08 = 38,688 + 12,022.4 → 四捨五入
  assert.equal(summary.fbpFeeTotal, 50710);
  assert.equal(summary.payoutTotal, 329654 - 50710);
  assert.equal(summary.qtyTotal, 247);
  assert.equal(summary.issueCount, 0);
});

test("小数の下代単価は明細ごとに円未満を切り捨てる", () => {
  const orders = [
    buildOrder({
      lines: [
        buildLine({ id: "l1", qty: 3, unitPriceSnapshot: 100.5 }),
        buildLine({ id: "l2", qty: 1, unitPriceSnapshot: 100.9 }),
      ],
    }),
  ];

  const summary = summarizePayoutLines(buildPayoutLineRows(orders, [], "2026-11"));

  // floor(301.5) + floor(100.9)
  assert.equal(summary.wholesaleTotal, 401);
});

test("下代の控えが無い明細は商品マスタの仕切価格で計算する", () => {
  const orders = [buildOrder({ lines: [buildLine({ unitPriceSnapshot: null, qty: 2 })] })];

  const withProduct = summarizePayoutLines(
    buildPayoutLineRows(orders, [buildProduct({ wholesalePrice: 1000 })], "2026-11"),
  );
  const withoutProduct = summarizePayoutLines(buildPayoutLineRows(orders, [], "2026-11"));

  assert.equal(withProduct.wholesaleTotal, 2000);
  assert.equal(withoutProduct.wholesaleTotal, 0);
});

test("別クライアントの同じJANの商品マスタは使わない", () => {
  const orders = [buildOrder({ lines: [buildLine({ unitPriceSnapshot: null, qty: 2 })] })];

  const rows = buildPayoutLineRows(
    orders,
    [buildProduct({ clientId: "client-b", wholesalePrice: 9999 })],
    "2026-11",
  );

  assert.equal(rows[0].product, undefined);
  assert.equal(summarizePayoutLines(rows).wholesaleTotal, 0);
});

test("上代の控えが無い明細は手数料に含めず、手数料率の控えが無ければ8%で計算する", () => {
  const orders = [
    buildOrder({
      lines: [
        buildLine({ id: "l1", qty: 10, retailPriceSnapshot: null, payoutAmount: null }),
        buildLine({ id: "l2", qty: 10, retailPriceSnapshot: 1000, fbpFeeRateSnapshot: null }),
      ],
    }),
  ];

  const summary = summarizePayoutLines(buildPayoutLineRows(orders, [], "2026-11"));

  assert.equal(summary.fbpFeeTotal, 800);
  assert.equal(summary.issueCount, 1);
});

test("手数料の月合計がちょうど0.5円のときは切り上げる", () => {
  const orders = [
    buildOrder({
      lines: [buildLine({ qty: 1, retailPriceSnapshot: 25, fbpFeeRateSnapshot: 0.1 })],
    }),
  ];

  const summary = summarizePayoutLines(buildPayoutLineRows(orders, [], "2026-11"));

  assert.equal(summary.fbpFeeTotal, 3);
});
