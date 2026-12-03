import { addMonths, lastDayOfMonth } from "@/lib/business-days";
import { formatUnitPriceMilli } from "@/lib/freee-rounding";
import type { BillingDocumentDraft, BillingDocumentKind } from "@/lib/monthly-billing";
import { calculatePaymentDate, type PaymentTerms } from "@/lib/payment-terms";

// 計算済みの帳票（BillingDocumentDraft）を、freee請求書APIに送る内容へ変換する。
// freeeにもDBにも触らない純粋な変換だけを置く。
//
// 書式は、すでに動いている立替請求の自動化（GAS）に合わせている: 敬称「御中」、日付は対象月の月末、振込。
// 立替請求は税込額をそのまま請求するので内税だが、こちらは税抜の下代がもとなので外税にする。

export type FreeeDocumentEndpoint = "invoices" | "purchase_orders";

export type FreeeDocumentLine = {
  type: "item";
  description: string;
  sales_date?: string;
  quantity: number;
  unit_price: string;
  tax_rate: number;
  reduced_tax_rate?: boolean;
};

type FreeeDocumentBase = {
  company_id: number;
  partner_id: number;
  partner_title: "御中";
  subject: string;
  tax_entry_method: "out";
  tax_fraction: "omit";
  line_amount_fraction: "omit";
  withholding_tax_entry_method: "out";
  memo: string;
  lines: FreeeDocumentLine[];
};

export type FreeeInvoicePayload = FreeeDocumentBase & {
  billing_date: string;
  payment_date: string;
  payment_type: "transfer";
};

export type FreeePurchaseOrderPayload = FreeeDocumentBase & {
  purchase_order_date: string;
};

export type FreeeDocumentRequest =
  | { endpoint: "invoices"; payload: FreeeInvoicePayload }
  | { endpoint: "purchase_orders"; payload: FreeePurchaseOrderPayload };

/**
 * 帳票の日付の例外指定。請求が漏れていた過去の月をあとから請求するときなどに使う。
 * 空（null）の項目は、通常の決まり（請求日は対象月の月末、入金期日は宛先の設定）で計算する。
 */
export type BillingDateOverride = {
  /** 請求日・発注日（YYYY-MM-DD）。 */
  documentDate: string | null;
  /** 入金期日（YYYY-MM-DD）。発注書には無い。 */
  paymentDate: string | null;
};

export type FreeeDocumentContext = {
  companyId: number;
  freeePartnerId: number;
  /** 問屋への請求書の入金期日の設定。最低手数料の差額請求は翌月末で固定する。 */
  paymentTerms: PaymentTerms | null;
  dateOverride?: BillingDateOverride | null;
};

const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** 例外指定の日付が正しい形かを確かめる。入金期日が請求日より前になる指定は受け付けない。 */
export function assertBillingDateOverride(override: BillingDateOverride) {
  for (const value of [override.documentDate, override.paymentDate]) {
    // 2月30日のような存在しない日付は、Date に直すと別の日になるので、それで見分ける。
    if (value !== null && (!DATE_PATTERN.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value)) {
      throw new Error(`日付の指定が正しくありません: ${value}`);
    }
  }

  if (override.documentDate && override.paymentDate && override.paymentDate < override.documentDate) {
    throw new Error("入金期日が請求日より前になっています。");
  }
}

/** 最低手数料の差額請求の入金期日: 翌月末。 */
const MINIMUM_FEE_PAYMENT_TERMS: PaymentTerms = { monthOffset: 1, day: 31 };

const SUBJECT_SUFFIX: Record<BillingDocumentKind, string> = {
  wholesaler_invoice: "ご請求",
  maker_purchase_order: "発注",
  minimum_fee_invoice: "最低保証金",
};

/**
 * 帳票を見分けるための印。freeeの「社内メモ」に入れておき、作成の前に同じ印の帳票が
 * すでに無いかを探すことで、通信の途中で失敗したときの二重作成を防ぐ。
 */
export function buildBillingMarker(
  document: Pick<BillingDocumentDraft, "month" | "kind" | "billingPartnerId" | "clientId">,
) {
  return `oms:${document.month}:${document.kind}:${document.billingPartnerId ?? "-"}:${document.clientId ?? "-"}`;
}

export function formatBillingMonthLabel(month: string) {
  const [year, monthNumber] = month.split("-");

  return `${year}年${Number(monthNumber)}月分`;
}

/** 帳票の日付（請求日・発注日）: 対象月の月末。 */
export function billingDocumentDate(month: string) {
  return lastDayOfMonth(month);
}

/** 帳票の入金期日。発注書には無いので null。 */
export function billingPaymentDate(
  document: Pick<BillingDocumentDraft, "month" | "kind">,
  paymentTerms: PaymentTerms | null,
) {
  if (document.kind === "maker_purchase_order") {
    return null;
  }

  if (document.kind === "minimum_fee_invoice") {
    return calculatePaymentDate(document.month, MINIMUM_FEE_PAYMENT_TERMS);
  }

  if (!paymentTerms) {
    throw new Error("入金期日の設定が無いため、請求書を作れません。");
  }

  return calculatePaymentDate(document.month, paymentTerms);
}

/** 計算済みの帳票を、freeeに送る内容に変換する。作成を止める帳票（blocked）は渡さないこと。 */
export function buildFreeeDocumentRequest(
  document: BillingDocumentDraft,
  context: FreeeDocumentContext,
): FreeeDocumentRequest {
  if (document.blocked) {
    throw new Error("作成を止める帳票はfreeeに送れません。");
  }

  if (document.lines.length === 0) {
    throw new Error("明細の無い帳票はfreeeに送れません。");
  }

  const isPurchaseOrder = document.kind === "maker_purchase_order";
  const base: FreeeDocumentBase = {
    company_id: context.companyId,
    partner_id: context.freeePartnerId,
    partner_title: "御中",
    subject: `${formatBillingMonthLabel(document.month)} ${SUBJECT_SUFFIX[document.kind]}`,
    tax_entry_method: "out",
    tax_fraction: "omit",
    line_amount_fraction: "omit",
    withholding_tax_entry_method: "out",
    memo: buildBillingMarker(document),
    lines: document.lines.map((line) => {
      const converted: FreeeDocumentLine = {
        type: "item",
        description: line.description,
        quantity: line.qty,
        unit_price: formatUnitPriceMilli(line.unitPriceMilli),
        tax_rate: line.taxRatePercent,
      };

      // 発注書の明細には取引日の欄が無い。
      if (!isPurchaseOrder && line.salesDate) {
        converted.sales_date = line.salesDate;
      }

      // 8%は軽減税率（食品）として扱う。
      if (line.taxRatePercent === 8) {
        converted.reduced_tax_rate = true;
      }

      return converted;
    }),
  };

  const override = context.dateOverride ?? null;

  if (override) {
    assertBillingDateOverride(override);
  }

  const documentDate = override?.documentDate ?? billingDocumentDate(document.month);

  if (isPurchaseOrder) {
    return {
      endpoint: "purchase_orders",
      payload: { ...base, purchase_order_date: documentDate },
    };
  }

  // 入金期日を指定してあれば、宛先に入金期日の設定が無くても作れる。
  const paymentDate =
    override?.paymentDate ??
    billingPaymentDate(document, context.paymentTerms) ??
    lastDayOfMonth(addMonths(document.month, 1));

  // 請求日だけを指定した結果、計算した入金期日のほうが前になる場合は作らない。
  if (override && paymentDate < documentDate) {
    throw new Error(`入金期日（${paymentDate}）が請求日（${documentDate}）より前になっています。日付の指定を見直してください。`);
  }

  return {
    endpoint: "invoices",
    payload: {
      ...base,
      billing_date: documentDate,
      payment_date: paymentDate,
      payment_type: "transfer",
    },
  };
}

/**
 * 帳票の中身を表す文字列。前回freeeに送ったときの値と比べて、作り直しが要るかを判定する。
 * 商品名（摘要）は含めない。商品マスタで名前を直しただけで、過去の全帳票が「差分あり」になるのを避けるため。
 */
export function describeBillingDocumentForDiff(
  request: FreeeDocumentRequest,
  document: Pick<BillingDocumentDraft, "amountExcludingTax" | "taxAmount" | "totalAmount">,
) {
  const { payload } = request;

  return JSON.stringify({
    endpoint: request.endpoint,
    partner: payload.partner_id,
    date: "billing_date" in payload ? payload.billing_date : payload.purchase_order_date,
    paymentDate: "payment_date" in payload ? payload.payment_date : null,
    subject: payload.subject,
    lines: payload.lines.map((line) => [
      line.quantity,
      line.unit_price,
      line.tax_rate,
      line.sales_date ?? null,
    ]),
    totals: [document.amountExcludingTax, document.taxAmount, document.totalAmount],
  });
}
