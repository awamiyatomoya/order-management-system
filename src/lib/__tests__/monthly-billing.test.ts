import assert from "node:assert/strict";
import { test } from "node:test";
import {
  divideRoundHalfUp,
  formatUnitPriceMilli,
  predictFreeeLineAmount,
  predictFreeeTaxAmount,
} from "@/lib/freee-rounding";
import {
  buildMonthlyBilling,
  isMinimumFeeMonth,
  summarizeClientMonth,
  type BillingClient,
  type BillingPartner,
  type BillingReturnLine,
  type BillingSaleLine,
  type BillingSupplier,
  type MonthlyBillingInput,
} from "@/lib/monthly-billing";

const MONTH = "2026-11";

function buildSale(overrides: Partial<BillingSaleLine> = {}): BillingSaleLine {
  return {
    clientId: "client-a",
    supplierId: "supplier-a",
    orderNo: "PO-001",
    arrivalDate: "2026-11-10",
    lineNo: 1,
    jan: "4573587783667",
    productName: "ダーマインショット",
    qty: 300,
    unitPrice: 1290,
    taxRate: 0.1,
    retailPrice: 2480,
    fbpFeeRate: 0.08,
    ...overrides,
  };
}

function buildReturn(overrides: Partial<BillingReturnLine> = {}): BillingReturnLine {
  return {
    billingPartnerId: "partner-oyama",
    clientId: "client-a",
    slipNo: "HS0219880",
    slipDate: "2026-11-19",
    lineNo: 1,
    jan: "4573587783667",
    productName: "ダーマインショット",
    qty: 195,
    unitPrice: 1290,
    taxRate: 0.1,
    retailPrice: 2480,
    fbpFeeRate: 0.08,
    ...overrides,
  };
}

const clientA: BillingClient = {
  id: "client-a",
  name: "メーカーA",
  billingPartnerId: "partner-maker-a",
  minimumFeeStartMonth: null,
  minimumFeeEndMonth: null,
};

const supplierA: BillingSupplier = {
  id: "supplier-a",
  clientId: "client-a",
  name: "大山",
  billingPartnerId: "partner-oyama",
  billingMode: "invoice",
};

const partnerOyama: BillingPartner = {
  id: "partner-oyama",
  kind: "wholesaler",
  name: "株式会社大山",
  freeePartnerId: 111,
  paymentMonthOffset: 1,
  paymentDay: 31,
};

const partnerMakerA: BillingPartner = {
  id: "partner-maker-a",
  kind: "maker",
  name: "メーカーA株式会社",
  freeePartnerId: 222,
  paymentMonthOffset: null,
  paymentDay: null,
};

function buildInput(overrides: Partial<MonthlyBillingInput> = {}): MonthlyBillingInput {
  return {
    month: MONTH,
    clients: [clientA],
    suppliers: [supplierA],
    partners: [partnerOyama, partnerMakerA],
    sales: [],
    returns: [],
    ...overrides,
  };
}

function findDocument(result: ReturnType<typeof buildMonthlyBilling>, kind: string, clientOrPartner?: string) {
  const found = result.documents.find(
    (document) =>
      document.kind === kind &&
      (clientOrPartner === undefined ||
        document.clientId === clientOrPartner ||
        document.billingPartnerId === clientOrPartner),
  );

  assert.ok(found, `${kind} の帳票が見つかりません`);

  return found;
}

test("整数の割り算は、ちょうど半分を大きい方へ丸める", () => {
  assert.equal(divideRoundHalfUp(5, 2), 3);
  assert.equal(divideRoundHalfUp(-5, 2), -2);
  assert.equal(divideRoundHalfUp(12_022_400_000, 1_000_000), 12022);
  assert.equal(divideRoundHalfUp(-38_688_000_000, 1_000_000), -38688);
});

test("freeeの行金額は円未満を切り捨て、マイナスは0に近づける", () => {
  assert.equal(predictFreeeLineAmount(3, 1_091_600), 3274);
  assert.equal(predictFreeeLineAmount(-3, 1_091_600), -3274);
  assert.equal(predictFreeeLineAmount(195, 1_290_000), 251550);
  assert.equal(predictFreeeTaxAmount(329_654, 10), 32965);
  assert.equal(predictFreeeTaxAmount(1999, 8), 159);
});

test("単価は小数3桁までの文字列にする", () => {
  assert.equal(formatUnitPriceMilli(1_091_600), "1091.6");
  assert.equal(formatUnitPriceMilli(1_290_000), "1290");
  assert.equal(formatUnitPriceMilli(-164_918), "-164.918");
  assert.equal(formatUnitPriceMilli(5), "0.005");
});

test("返品195個は、問屋 -251,550円・手数料 -38,688円・メーカー -212,862円になる", () => {
  const summary = summarizeClientMonth({
    clientId: "client-a",
    sales: [],
    returns: [buildReturn()],
    minimumFeeApplies: false,
  });

  assert.equal(summary.returnsWholesale, 251550);
  assert.equal(summary.feeTotal, -38688);
  assert.equal(summary.payoutTotal, -212862);
});

test("返品が無い月の合計は「月次振り込み」画面の式と同じになる", () => {
  const summary = summarizeClientMonth({
    clientId: "client-a",
    sales: [
      buildSale({ qty: 195 }),
      buildSale({ jan: "4580602370726", qty: 52, unitPrice: 1502, retailPrice: 2890 }),
    ],
    returns: [],
    minimumFeeApplies: false,
  });

  assert.equal(summary.salesWholesale, 329654);
  assert.equal(summary.feeTotal, 50710);
  assert.equal(summary.payoutTotal, 329654 - 50710);
});

test("問屋への請求書は発注番号×商品で1行ずつ並べ、返品をマイナス行で相殺する", () => {
  const result = buildMonthlyBilling(
    buildInput({
      sales: [
        buildSale({ orderNo: "PO-002", arrivalDate: "2026-11-20", qty: 100 }),
        buildSale({ orderNo: "PO-001", arrivalDate: "2026-11-05", qty: 300 }),
      ],
      returns: [buildReturn()],
    }),
  );
  const invoice = findDocument(result, "wholesaler_invoice");

  assert.deepEqual(
    invoice.lines.map((line) => [line.kind, line.description, line.qty, line.amount]),
    [
      ["sale", "PO-001 ダーマインショット", 300, 387000],
      ["sale", "PO-002 ダーマインショット", 100, 129000],
      ["return", "返品 HS0219880 ダーマインショット", -195, -251550],
    ],
  );
  assert.equal(invoice.amountExcludingTax, 387000 + 129000 - 251550);
  assert.equal(invoice.taxAmount, 26445);
  assert.equal(invoice.totalAmount, 264450 + 26445);
  assert.equal(invoice.blocked, false);
});

test("同じ問屋に紐づく複数メーカーの売上を1枚にまとめる", () => {
  const result = buildMonthlyBilling(
    buildInput({
      clients: [clientA, { ...clientA, id: "client-b", name: "メーカーB", billingPartnerId: null }],
      suppliers: [supplierA, { ...supplierA, id: "supplier-b", clientId: "client-b" }],
      sales: [
        buildSale({ qty: 10 }),
        buildSale({ clientId: "client-b", supplierId: "supplier-b", orderNo: "PO-B1", qty: 5 }),
      ],
    }),
  );
  const invoices = result.documents.filter((document) => document.kind === "wholesaler_invoice");

  assert.equal(invoices.length, 1);
  assert.equal(invoices[0].lines.length, 2);
  assert.equal(invoices[0].amountExcludingTax, 15 * 1290);
});

test("発注書は手数料差引後の単価で並べ、合計が画面の式に一致するよう端数調整を足す", () => {
  // 1個あたり 1290 − 2480×0.08 = 1091.6 円
  const result = buildMonthlyBilling(
    buildInput({
      sales: [
        buildSale({ orderNo: "PO-001", qty: 3 }),
        buildSale({ orderNo: "PO-002", qty: 4 }),
        buildSale({ jan: "4580602370726", productName: "スキンセラム", qty: 52, unitPrice: 1502, retailPrice: 2890 }),
      ],
    }),
  );
  const purchaseOrder = findDocument(result, "maker_purchase_order", "client-a");
  const summary = result.clientSummaries.find((entry) => entry.clientId === "client-a");

  assert.ok(summary);
  // 下代 7×1290 + 52×1502 = 87,134 / 手数料 round(1388.8 + 12022.4) = 13,411
  assert.equal(summary.payoutTotal, 87134 - 13411);
  assert.equal(purchaseOrder.amountExcludingTax, summary.payoutTotal);
  assert.deepEqual(
    purchaseOrder.lines.map((line) => [line.kind, line.qty, line.unitPriceMilli, line.amount]),
    [
      ["sale", 7, 1_091_600, 7641],
      ["sale", 52, 1_270_800, 66081],
      ["adjustment", 1, 1000, 1],
    ],
  );
  assert.ok(purchaseOrder.lines.every((line) => !line.description.includes("手数料")));
});

test("発注書の返品はマイナス数量の行になり、合計は 下代 − 返品 − 手数料 に一致する", () => {
  const result = buildMonthlyBilling(buildInput({ sales: [buildSale({ qty: 300 })], returns: [buildReturn()] }));
  const purchaseOrder = findDocument(result, "maker_purchase_order", "client-a");
  const summary = result.clientSummaries[0];

  // 下代 387,000 − 返品 251,550 − 手数料 round(59,520 − 38,688) = 20,832
  assert.equal(summary.feeTotal, 20832);
  assert.equal(summary.payoutTotal, 387000 - 251550 - 20832);
  assert.equal(purchaseOrder.amountExcludingTax, summary.payoutTotal);
  assert.deepEqual(
    purchaseOrder.lines.map((line) => [line.kind, line.qty, line.amount]),
    [
      ["sale", 300, 327480],
      ["return", -195, -212862],
    ],
  );
});

test("8%と10%の商品が混ざる発注書は、税率ごとに合計が合うよう端数調整を分ける", () => {
  const result = buildMonthlyBilling(
    buildInput({
      sales: [
        buildSale({ qty: 3 }),
        buildSale({
          jan: "4900000000017",
          productName: "サプリ",
          qty: 7,
          unitPrice: 1000,
          retailPrice: 1999,
          taxRate: 0.08,
          fbpFeeRate: 0.0825,
        }),
      ],
    }),
  );
  const purchaseOrder = findDocument(result, "maker_purchase_order", "client-a");
  const summary = result.clientSummaries[0];

  // 手数料 595.2 + 1154.4225 = 1749.6225 → 1750。税率ごとには 10%: 595、8%: 1155 に割り振る
  assert.equal(summary.feeTotal, 1750);
  assert.equal(purchaseOrder.amountExcludingTax, summary.payoutTotal);
  assert.deepEqual(
    purchaseOrder.taxBreakdown.map((entry) => [entry.taxRatePercent, entry.amountExcludingTax]),
    [
      [10, 3870 - 595],
      [8, 7000 - 1155],
    ],
  );
  // 1000 − 1999×0.0825 = 835.0825 → 小数3桁に丸めて 835.083
  const supplementLine = purchaseOrder.lines.find((line) => line.description.includes("サプリ"));

  assert.equal(supplementLine?.unitPriceMilli, 835_083);
  assert.equal(purchaseOrder.blocked, false);
});

test("手数料が10万円に届かない月は、適用期間内のメーカーにだけ差額を請求する", () => {
  const inPeriod: BillingClient = { ...clientA, minimumFeeStartMonth: "2026-04", minimumFeeEndMonth: "2026-11" };
  const ended: BillingClient = { ...clientA, minimumFeeStartMonth: "2026-04", minimumFeeEndMonth: "2026-10" };
  const sales = [buildSale({ qty: 300 })];

  const charged = buildMonthlyBilling(buildInput({ clients: [inPeriod], sales }));
  const notCharged = buildMonthlyBilling(buildInput({ clients: [ended], sales }));
  const feeInvoice = findDocument(charged, "minimum_fee_invoice", "client-a");

  // 手数料 2480×300×0.08 = 59,520 → 差額 40,480
  assert.equal(feeInvoice.amountExcludingTax, 40480);
  assert.equal(feeInvoice.taxAmount, 4048);
  assert.equal(feeInvoice.lines[0].description, "11月分最低保証金");
  assert.equal(
    notCharged.documents.some((document) => document.kind === "minimum_fee_invoice"),
    false,
  );
});

test("手数料が10万円以上の月は差額を請求しない", () => {
  const client: BillingClient = { ...clientA, minimumFeeStartMonth: "2026-04", minimumFeeEndMonth: null };
  const result = buildMonthlyBilling(buildInput({ clients: [client], sales: [buildSale({ qty: 600 })] }));

  assert.equal(result.clientSummaries[0].feeTotal, 119040);
  assert.equal(
    result.documents.some((document) => document.kind === "minimum_fee_invoice"),
    false,
  );
});

test("売上が無い月も、返品で手数料がマイナスの月も、10万円との差額を請求する", () => {
  const client: BillingClient = { ...clientA, minimumFeeStartMonth: "2026-04", minimumFeeEndMonth: null };

  const noSales = buildMonthlyBilling(buildInput({ clients: [client] }));
  const onlyReturns = buildMonthlyBilling(buildInput({ clients: [client], returns: [buildReturn()] }));

  assert.equal(findDocument(noSales, "minimum_fee_invoice").amountExcludingTax, 100000);
  assert.equal(
    noSales.documents.some((document) => document.kind === "maker_purchase_order"),
    false,
  );
  assert.equal(findDocument(onlyReturns, "minimum_fee_invoice").amountExcludingTax, 138688);
});

test("最低手数料の適用月は開始月と終了月を含む。開始月が無ければ適用しない", () => {
  assert.equal(isMinimumFeeMonth({ minimumFeeStartMonth: null, minimumFeeEndMonth: null }, MONTH), false);
  assert.equal(isMinimumFeeMonth({ minimumFeeStartMonth: "2026-11", minimumFeeEndMonth: "2026-11" }, MONTH), true);
  assert.equal(isMinimumFeeMonth({ minimumFeeStartMonth: "2026-12", minimumFeeEndMonth: null }, MONTH), false);
  assert.equal(isMinimumFeeMonth({ minimumFeeStartMonth: "2026-01", minimumFeeEndMonth: null }, MONTH), true);
});

test("契約の終了月があれば、最低手数料はその月の分までで止まる", () => {
  const client = { minimumFeeStartMonth: "2026-01", minimumFeeEndMonth: null };

  assert.equal(isMinimumFeeMonth({ ...client, contractEndMonth: "2026-11" }, MONTH), true);
  assert.equal(isMinimumFeeMonth({ ...client, contractEndMonth: "2026-10" }, MONTH), false);
  assert.equal(isMinimumFeeMonth({ ...client, contractEndMonth: null }, MONTH), true);
});

test("返品が売上を上回ってマイナスになる帳票は作成を止める", () => {
  const result = buildMonthlyBilling(buildInput({ sales: [buildSale({ qty: 10 })], returns: [buildReturn()] }));
  const invoice = findDocument(result, "wholesaler_invoice");
  const purchaseOrder = findDocument(result, "maker_purchase_order", "client-a");

  assert.equal(invoice.blocked, true);
  assert.equal(purchaseOrder.blocked, true);
  assert.ok(invoice.issues.some((issue) => issue.code === "negative_total"));
});

test("入金期日やfreee取引先が未設定の宛先は作成を止める", () => {
  const result = buildMonthlyBilling(
    buildInput({
      partners: [
        { ...partnerOyama, paymentMonthOffset: null, paymentDay: null },
        { ...partnerMakerA, freeePartnerId: null },
      ],
      sales: [buildSale()],
    }),
  );

  assert.deepEqual(
    findDocument(result, "wholesaler_invoice").issues.map((issue) => issue.code),
    ["payment_terms_missing"],
  );
  assert.deepEqual(
    findDocument(result, "maker_purchase_order", "client-a").issues.map((issue) => issue.code),
    ["freee_partner_missing"],
  );
});

test("請求先が未設定の卸先の売上は請求書に入れず、全体の注意として知らせる。発注書には入れる", () => {
  const result = buildMonthlyBilling(
    buildInput({
      suppliers: [{ ...supplierA, billingPartnerId: null, billingMode: "unset" }],
      sales: [buildSale({ qty: 10 })],
    }),
  );

  assert.equal(
    result.documents.some((document) => document.kind === "wholesaler_invoice"),
    false,
  );
  assert.deepEqual(
    result.globalIssues.map((issue) => issue.code),
    ["supplier_unset"],
  );
  assert.equal(findDocument(result, "maker_purchase_order", "client-a").amountExcludingTax, 12900 - 1984);
});

test("請求対象外の卸先の売上は、注意を出さずに請求書から外す", () => {
  const result = buildMonthlyBilling(
    buildInput({
      suppliers: [{ ...supplierA, billingMode: "excluded" }],
      sales: [buildSale({ qty: 10 })],
    }),
  );

  assert.equal(
    result.documents.some((document) => document.kind === "wholesaler_invoice"),
    false,
  );
  assert.deepEqual(result.globalIssues, []);
});

test("控えが欠けた明細がある帳票は作成を止める", () => {
  const result = buildMonthlyBilling(
    buildInput({ sales: [buildSale(), buildSale({ orderNo: "PO-009", retailPrice: null })] }),
  );
  const purchaseOrder = findDocument(result, "maker_purchase_order", "client-a");

  assert.equal(purchaseOrder.blocked, true);
  assert.ok(purchaseOrder.issues.some((issue) => issue.code === "missing_snapshot"));
  // 問屋への請求書は下代と税率があれば作れる
  assert.equal(findDocument(result, "wholesaler_invoice").blocked, false);
});

test("当月到着で未発送の受注と、伝票単価がマスタと違う返品は注意として出す", () => {
  const result = buildMonthlyBilling(
    buildInput({
      sales: [buildSale()],
      returns: [buildReturn({ qty: 1, unitPrice: 1200, masterWholesalePrice: 1290 })],
      unshippedOrders: [{ clientId: "client-a", supplierId: "supplier-a", orderNo: "PO-777" }],
    }),
  );
  const invoice = findDocument(result, "wholesaler_invoice");

  assert.deepEqual(
    invoice.issues.map((issue) => [issue.code, issue.severity]),
    [
      ["return_price_mismatch", "warn"],
      ["unshipped_orders", "warn"],
    ],
  );
  assert.equal(invoice.blocked, false);
});
