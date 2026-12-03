import assert from "node:assert/strict";
import { test } from "node:test";
import {
  billingPaymentDate,
  buildBillingMarker,
  buildFreeeDocumentRequest,
  describeBillingDocumentForDiff,
} from "@/lib/freee-payloads";
import { buildMonthlyBilling, type MonthlyBillingInput } from "@/lib/monthly-billing";

const input: MonthlyBillingInput = {
  month: "2026-11",
  clients: [
    {
      id: "client-a",
      name: "メーカーA",
      billingPartnerId: "partner-maker-a",
      minimumFeeStartMonth: "2026-04",
      minimumFeeEndMonth: null,
    },
  ],
  suppliers: [
    {
      id: "supplier-a",
      clientId: "client-a",
      name: "問屋",
      billingPartnerId: "partner-wholesaler",
      billingMode: "invoice",
    },
  ],
  partners: [
    {
      id: "partner-wholesaler",
      kind: "wholesaler",
      name: "サンプル問屋",
      freeePartnerId: 111,
      paymentMonthOffset: 2,
      paymentDay: 20,
    },
    {
      id: "partner-maker-a",
      kind: "maker",
      name: "メーカーA株式会社",
      freeePartnerId: 222,
      paymentMonthOffset: null,
      paymentDay: null,
    },
  ],
  sales: [
    {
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
    },
    {
      clientId: "client-a",
      supplierId: "supplier-a",
      orderNo: "PO-002",
      arrivalDate: "2026-11-12",
      lineNo: 1,
      jan: "4900000000017",
      productName: "サプリ",
      qty: 7,
      unitPrice: 1000,
      taxRate: 0.08,
      retailPrice: 1999,
      fbpFeeRate: 0.0825,
    },
  ],
  returns: [
    {
      billingPartnerId: "partner-wholesaler",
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
    },
  ],
};

const result = buildMonthlyBilling(input);

function documentOf(kind: string) {
  const found = result.documents.find((document) => document.kind === kind);

  assert.ok(found);

  return found;
}

test("問屋への請求書は、外税・端数切り捨て・月末日付・設定した入金期日で送る", () => {
  const invoice = documentOf("wholesaler_invoice");
  const request = buildFreeeDocumentRequest(invoice, {
    companyId: 1,
    freeePartnerId: 111,
    paymentTerms: { monthOffset: 2, day: 20 },
  });

  assert.equal(request.endpoint, "invoices");
  assert.ok(request.endpoint === "invoices");
  assert.equal(request.payload.billing_date, "2026-11-30");
  assert.equal(request.payload.payment_date, "2027-01-20");
  assert.equal(request.payload.payment_type, "transfer");
  assert.equal(request.payload.partner_title, "御中");
  assert.equal(request.payload.subject, "2026年11月分 ご請求");
  assert.equal(request.payload.tax_entry_method, "out");
  assert.equal(request.payload.tax_fraction, "omit");
  assert.equal(request.payload.memo, "oms:2026-11:wholesaler_invoice:partner-wholesaler:-");
  assert.deepEqual(request.payload.lines, [
    {
      type: "item",
      description: "PO-001 ダーマインショット",
      quantity: 300,
      unit_price: "1290",
      tax_rate: 10,
      sales_date: "2026-11-10",
    },
    {
      type: "item",
      description: "PO-002 サプリ",
      quantity: 7,
      unit_price: "1000",
      tax_rate: 8,
      sales_date: "2026-11-12",
      reduced_tax_rate: true,
    },
    {
      type: "item",
      description: "返品 HS0219880 ダーマインショット",
      quantity: -195,
      unit_price: "1290",
      tax_rate: 10,
      sales_date: "2026-11-19",
    },
  ]);
});

test("メーカーへの発注書は、発注日が月末で、明細に取引日を入れない", () => {
  const purchaseOrder = documentOf("maker_purchase_order");
  const request = buildFreeeDocumentRequest(purchaseOrder, {
    companyId: 1,
    freeePartnerId: 222,
    paymentTerms: null,
  });

  assert.ok(request.endpoint === "purchase_orders");
  assert.equal(request.payload.purchase_order_date, "2026-11-30");
  assert.equal(request.payload.subject, "2026年11月分 発注");
  assert.equal(request.payload.memo, "oms:2026-11:maker_purchase_order:partner-maker-a:client-a");
  assert.ok(request.payload.lines.every((line) => !("sales_date" in line)));
  assert.equal(request.payload.lines[0].unit_price, "1091.6");
  assert.equal(request.payload.lines.find((line) => line.tax_rate === 8)?.reduced_tax_rate, true);
});

test("最低手数料の差額請求は、入金期日を翌月末にする", () => {
  const feeInvoice = documentOf("minimum_fee_invoice");
  const request = buildFreeeDocumentRequest(feeInvoice, {
    companyId: 1,
    freeePartnerId: 222,
    paymentTerms: null,
  });

  assert.ok(request.endpoint === "invoices");
  assert.equal(request.payload.payment_date, "2026-12-31");
  assert.equal(request.payload.subject, "2026年11月分 最低保証金");
  assert.equal(request.payload.lines.length, 1);
  assert.equal(request.payload.lines[0].tax_rate, 10);
});

test("入金期日の設定が無い問屋への請求書と、作成を止める帳票は送れない", () => {
  const invoice = documentOf("wholesaler_invoice");

  assert.throws(() => billingPaymentDate(invoice, null));
  assert.throws(() =>
    buildFreeeDocumentRequest(
      { ...invoice, blocked: true },
      { companyId: 1, freeePartnerId: 111, paymentTerms: { monthOffset: 1, day: 31 } },
    ),
  );
});

test("帳票を見分ける印は、月・種別・宛先・メーカーで決まる", () => {
  assert.equal(
    buildBillingMarker({
      month: "2026-11",
      kind: "minimum_fee_invoice",
      billingPartnerId: "p1",
      clientId: "c1",
    }),
    "oms:2026-11:minimum_fee_invoice:p1:c1",
  );
});

test("差分の判定は、商品名が変わっても同じで、数量が変われば変わる", () => {
  const invoice = documentOf("wholesaler_invoice");
  const context = { companyId: 1, freeePartnerId: 111, paymentTerms: { monthOffset: 2, day: 20 } };
  const original = describeBillingDocumentForDiff(buildFreeeDocumentRequest(invoice, context), invoice);
  const renamed = {
    ...invoice,
    lines: invoice.lines.map((line) => ({ ...line, description: `${line.description}（新名称）` })),
  };
  const changed = {
    ...invoice,
    lines: invoice.lines.map((line, index) => (index === 0 ? { ...line, qty: line.qty + 1 } : line)),
  };

  assert.equal(describeBillingDocumentForDiff(buildFreeeDocumentRequest(renamed, context), renamed), original);
  assert.notEqual(describeBillingDocumentForDiff(buildFreeeDocumentRequest(changed, context), changed), original);
});

test("日付を例外的に指定した請求書は、指定した請求日・入金期日で送る（明細の取引日は変えない）", () => {
  const invoice = documentOf("wholesaler_invoice");
  const context = { companyId: 1, freeePartnerId: 111, paymentTerms: { monthOffset: 2, day: 20 } };
  const request = buildFreeeDocumentRequest(invoice, {
    ...context,
    dateOverride: { documentDate: "2026-12-03", paymentDate: "2026-12-31" },
  });

  assert.ok(request.endpoint === "invoices");
  assert.equal(request.payload.billing_date, "2026-12-03");
  assert.equal(request.payload.payment_date, "2026-12-31");
  assert.equal(request.payload.subject, "2026年11月分 ご請求");
  assert.equal(request.payload.lines[0].sales_date, "2026-11-10");

  // 日付を指定すると、指定しない場合とは別の内容として扱う（作り直しで日付が元に戻らないように）。
  assert.notEqual(
    describeBillingDocumentForDiff(request, invoice),
    describeBillingDocumentForDiff(buildFreeeDocumentRequest(invoice, context), invoice),
  );
});

test("入金期日だけを指定すると、請求日は月末のままになる。入金期日の設定が無い宛先でも作れる", () => {
  const invoice = documentOf("wholesaler_invoice");
  const request = buildFreeeDocumentRequest(invoice, {
    companyId: 1,
    freeePartnerId: 111,
    paymentTerms: null,
    dateOverride: { documentDate: null, paymentDate: "2027-02-28" },
  });

  assert.ok(request.endpoint === "invoices");
  assert.equal(request.payload.billing_date, "2026-11-30");
  assert.equal(request.payload.payment_date, "2027-02-28");
});

test("発注書は、発注日だけを指定できる", () => {
  const purchaseOrder = documentOf("maker_purchase_order");
  const request = buildFreeeDocumentRequest(purchaseOrder, {
    companyId: 1,
    freeePartnerId: 222,
    paymentTerms: null,
    dateOverride: { documentDate: "2026-12-03", paymentDate: null },
  });

  assert.ok(request.endpoint === "purchase_orders");
  assert.equal(request.payload.purchase_order_date, "2026-12-03");
});

test("日付の指定が正しくない帳票は送れない", () => {
  const invoice = documentOf("wholesaler_invoice");
  const context = { companyId: 1, freeePartnerId: 111, paymentTerms: { monthOffset: 2, day: 20 } };
  const build = (documentDate: string | null, paymentDate: string | null) => () =>
    buildFreeeDocumentRequest(invoice, { ...context, dateOverride: { documentDate, paymentDate } });

  // 存在しない日付、形の違う日付。
  assert.throws(build("2026-02-30", "2026-03-31"));
  assert.throws(build("2026/12/03", "2026-12-31"));
  // 入金期日が請求日より前。
  assert.throws(build("2026-12-03", "2026-11-30"));
  // 請求日だけを先の日付にして、計算した入金期日（2027-01-20）のほうが前になる。
  assert.throws(build("2027-03-01", null));
});
