import {
  divideRoundHalfUp,
  floorDivide,
  predictFreeeLineAmount,
  predictFreeeTaxAmount,
  rateToBasisPoints,
  yenToCents,
} from "@/lib/freee-rounding";

// 月次の請求書・発注書の中身を計算する。DBにもfreeeにも触らない純粋な計算だけを置く。
//
// 金額の決まり（2026-12-01 に業務側と決めた内容）
// - 問屋への請求書: 問屋ごとに月1枚。明細は「発注番号×商品」1行。返品はマイナス行で相殺。
// - メーカーへの発注書: メーカーごとに月1枚。単価は「下代 − 上代×手数料率」。
//   合計は「月次振り込み」画面と同じ式（下代は明細ごとに切り捨て、手数料は月合計で四捨五入）を
//   正とし、行の合計との差は「端数調整」行で合わせる。
// - 返品も売上と同じ式で引く。手数料も「上代×数量×手数料率」だけ減る。
// - 月額最低手数料: 返品を引いた後の月の手数料が10万円未満なら、差額をメーカーへ請求する。

export const MINIMUM_MONTHLY_FEE = 100_000;

/** 最低手数料の差額請求に使う消費税率（%）。手数料は役務の対価なので標準税率。 */
export const MINIMUM_FEE_TAX_RATE_PERCENT = 10;

export type BillingDocumentKind =
  | "wholesaler_invoice"
  | "maker_purchase_order"
  | "minimum_fee_invoice";

export type BillingIssueCode =
  | "negative_total"
  | "missing_snapshot"
  | "partner_not_linked"
  | "freee_partner_missing"
  | "payment_terms_missing"
  | "unsupported_tax_rate"
  | "supplier_unset"
  | "unshipped_orders"
  | "return_price_mismatch"
  | "return_supplier_missing";

export type BillingIssue = {
  code: BillingIssueCode;
  /** block: この帳票は作成しない。warn: 作成はするが人に知らせる。 */
  severity: "block" | "warn";
  message: string;
};

export type BillingClient = {
  id: string;
  name: string;
  billingPartnerId: string | null;
  /** 最低手数料を適用する最初の月（YYYY-MM）。null なら適用しない。 */
  minimumFeeStartMonth: string | null;
  /** 最低手数料を適用する最後の月（YYYY-MM）。null なら終了月なし。 */
  minimumFeeEndMonth: string | null;
  /** 契約が終わった月（YYYY-MM）。最低手数料はこの月の分まで。無ければ契約中。 */
  contractEndMonth?: string | null;
};

export type BillingSupplierMode = "unset" | "invoice" | "excluded";

export type BillingSupplier = {
  id: string;
  clientId: string;
  name: string;
  billingPartnerId: string | null;
  billingMode: BillingSupplierMode;
};

export type BillingPartner = {
  id: string;
  kind: "wholesaler" | "maker";
  name: string;
  freeePartnerId: number | null;
  paymentMonthOffset: number | null;
  paymentDay: number | null;
};

/** 発送済み受注の明細1行。金額は受注確定時の控え（スナップショット）を使う。 */
export type BillingSaleLine = {
  clientId: string;
  supplierId: string;
  orderNo: string;
  arrivalDate: string;
  lineNo: number;
  jan: string;
  productName: string;
  qty: number;
  unitPrice: number | null;
  taxRate: number | null;
  retailPrice: number | null;
  fbpFeeRate: number | null;
};

/** 返品伝票の明細1行。qty は返品された数（正の数）。 */
export type BillingReturnLine = {
  billingPartnerId: string;
  clientId: string;
  slipNo: string;
  slipDate: string;
  lineNo: number;
  jan: string;
  productName: string;
  qty: number;
  unitPrice: number;
  taxRate: number;
  retailPrice: number;
  fbpFeeRate: number;
  /** 登録時点の商品マスタの仕切価格。伝票の単価と違えば注意を出す。 */
  masterWholesalePrice?: number | null;
};

/** 対象月に到着指定があるのに、まだ発送済みになっていない受注。 */
export type BillingUnshippedOrder = {
  clientId: string;
  supplierId: string;
  orderNo: string;
};

export type MonthlyBillingInput = {
  month: string;
  clients: BillingClient[];
  suppliers: BillingSupplier[];
  partners: BillingPartner[];
  sales: BillingSaleLine[];
  returns: BillingReturnLine[];
  unshippedOrders?: BillingUnshippedOrder[];
};

export type BillingDocumentLine = {
  /** 行の種類。adjustment は発注書の端数調整、fee は最低手数料の差額。 */
  kind: "sale" | "return" | "adjustment" | "fee";
  description: string;
  salesDate: string | null;
  /** 返品はマイナス。 */
  qty: number;
  /** 単価（1/1000円の整数）。 */
  unitPriceMilli: number;
  taxRatePercent: number;
  /** freeeが計算するはずの行金額（税抜・円）。 */
  amount: number;
};

export type BillingTaxBreakdown = {
  taxRatePercent: number;
  amountExcludingTax: number;
  tax: number;
};

export type ClientMonthSummary = {
  clientId: string;
  /** 売上の下代金額（明細ごとに円未満切り捨て）。 */
  salesWholesale: number;
  /** 返品の下代金額（伝票の単価×数量）。 */
  returnsWholesale: number;
  /** FBP手数料（返品を引いた後、月合計で四捨五入。マイナスもあり得る）。 */
  feeTotal: number;
  /** メーカーへの発注額（税抜）。 */
  payoutTotal: number;
  minimumFeeApplies: boolean;
  minimumFeeShortfall: number;
};

export type BillingDocumentDraft = {
  kind: BillingDocumentKind;
  month: string;
  billingPartnerId: string | null;
  clientId: string | null;
  partnerName: string;
  lines: BillingDocumentLine[];
  amountExcludingTax: number;
  taxBreakdown: BillingTaxBreakdown[];
  taxAmount: number;
  totalAmount: number;
  issues: BillingIssue[];
  blocked: boolean;
};

export type MonthlyBillingResult = {
  month: string;
  documents: BillingDocumentDraft[];
  clientSummaries: ClientMonthSummary[];
  /** 特定の帳票に結びつかない注意（請求先が未設定の卸先に売上がある、など）。 */
  globalIssues: BillingIssue[];
};

const MICRO = 1_000_000;

export function buildMonthlyBilling(input: MonthlyBillingInput): MonthlyBillingResult {
  const partnersById = new Map(input.partners.map((partner) => [partner.id, partner]));
  const suppliersById = new Map(input.suppliers.map((supplier) => [supplier.id, supplier]));
  const clientsById = new Map(input.clients.map((client) => [client.id, client]));
  const globalIssues: BillingIssue[] = [];
  const documents: BillingDocumentDraft[] = [];
  const clientSummaries: ClientMonthSummary[] = [];

  // --- 問屋への請求書 ---
  const wholesalerSales = new Map<string, BillingSaleLine[]>();
  const unsetSuppliers = new Map<string, number>();

  for (const sale of input.sales) {
    const supplier = suppliersById.get(sale.supplierId);

    if (supplier?.billingMode === "excluded") {
      continue;
    }

    if (!supplier || supplier.billingMode !== "invoice" || !supplier.billingPartnerId) {
      unsetSuppliers.set(sale.supplierId, (unsetSuppliers.get(sale.supplierId) ?? 0) + 1);
      continue;
    }

    pushTo(wholesalerSales, supplier.billingPartnerId, sale);
  }

  for (const [supplierId, lineCount] of unsetSuppliers) {
    const supplier = suppliersById.get(supplierId);
    const clientName = supplier ? clientsById.get(supplier.clientId)?.name ?? "" : "";

    globalIssues.push({
      code: "supplier_unset",
      severity: "warn",
      message: `卸先「${supplier?.name ?? supplierId}」${clientName ? `（${clientName}）` : ""}の請求先が未設定のため、売上${lineCount}行がどの請求書にも入っていません。`,
    });
  }

  const wholesalerReturns = new Map<string, BillingReturnLine[]>();

  for (const returned of input.returns) {
    pushTo(wholesalerReturns, returned.billingPartnerId, returned);
  }

  const wholesalerPartnerIds = new Set([...wholesalerSales.keys(), ...wholesalerReturns.keys()]);

  for (const partnerId of wholesalerPartnerIds) {
    documents.push(
      buildWholesalerInvoice({
        month: input.month,
        partner: partnersById.get(partnerId),
        partnerId,
        sales: wholesalerSales.get(partnerId) ?? [],
        returns: wholesalerReturns.get(partnerId) ?? [],
        suppliers: input.suppliers,
        unshippedOrders: input.unshippedOrders ?? [],
      }),
    );
  }

  // --- メーカーへの発注書と、最低手数料の差額請求 ---
  const salesByClient = new Map<string, BillingSaleLine[]>();
  const returnsByClient = new Map<string, BillingReturnLine[]>();

  for (const sale of input.sales) {
    pushTo(salesByClient, sale.clientId, sale);
  }
  for (const returned of input.returns) {
    pushTo(returnsByClient, returned.clientId, returned);
  }

  // 売上も返品も無い月でも、最低手数料の適用期間内なら差額請求が要るので、全クライアントを見る。
  const clientIds = new Set([
    ...input.clients.map((client) => client.id),
    ...salesByClient.keys(),
    ...returnsByClient.keys(),
  ]);

  for (const clientId of clientIds) {
    const client = clientsById.get(clientId);
    const sales = salesByClient.get(clientId) ?? [];
    const returns = returnsByClient.get(clientId) ?? [];
    const minimumFeeApplies = client ? isMinimumFeeMonth(client, input.month) : false;

    if (sales.length === 0 && returns.length === 0 && !minimumFeeApplies) {
      continue;
    }

    const maker = buildMakerDocuments({
      month: input.month,
      clientId,
      client,
      partner: client?.billingPartnerId ? partnersById.get(client.billingPartnerId) : undefined,
      sales,
      returns,
      minimumFeeApplies,
      unshippedOrders: (input.unshippedOrders ?? []).filter((order) => order.clientId === clientId),
    });

    clientSummaries.push(maker.summary);
    documents.push(...maker.documents);
  }

  documents.sort(compareDocuments);
  clientSummaries.sort((a, b) => a.clientId.localeCompare(b.clientId));

  return { month: input.month, documents, clientSummaries, globalIssues };
}

/**
 * 最低手数料を適用する月かどうか。開始月が無ければ適用しない。終了月が無ければ終わりなし。
 * 契約の終了月があれば、その月の分までで止まる。
 */
export function isMinimumFeeMonth(
  client: Pick<BillingClient, "minimumFeeStartMonth" | "minimumFeeEndMonth" | "contractEndMonth">,
  month: string,
) {
  if (!client.minimumFeeStartMonth) {
    return false;
  }

  if (month < client.minimumFeeStartMonth) {
    return false;
  }

  if (client.contractEndMonth && month > client.contractEndMonth) {
    return false;
  }

  return !client.minimumFeeEndMonth || month <= client.minimumFeeEndMonth;
}

/** メーカー×月の合計を出す。「月次振り込み」画面と同じ式に、返品の控除を足したもの。 */
export function summarizeClientMonth(input: {
  clientId: string;
  sales: BillingSaleLine[];
  returns: BillingReturnLine[];
  minimumFeeApplies: boolean;
}): ClientMonthSummary {
  let salesWholesale = 0;
  let returnsWholesale = 0;
  let feeMicro = 0;

  for (const sale of input.sales) {
    if (sale.unitPrice !== null) {
      salesWholesale += saleWholesaleAmount(sale.unitPrice, sale.qty);
    }
    if (sale.retailPrice !== null && sale.fbpFeeRate !== null) {
      feeMicro += feeMicroYen(sale.retailPrice, sale.qty, sale.fbpFeeRate);
    }
  }

  for (const returned of input.returns) {
    returnsWholesale += saleWholesaleAmount(returned.unitPrice, returned.qty);
    feeMicro -= feeMicroYen(returned.retailPrice, returned.qty, returned.fbpFeeRate);
  }

  const feeTotal = divideRoundHalfUp(feeMicro, MICRO);

  return {
    clientId: input.clientId,
    salesWholesale,
    returnsWholesale,
    feeTotal,
    payoutTotal: salesWholesale - returnsWholesale - feeTotal,
    minimumFeeApplies: input.minimumFeeApplies,
    minimumFeeShortfall: input.minimumFeeApplies ? Math.max(0, MINIMUM_MONTHLY_FEE - feeTotal) : 0,
  };
}

function buildWholesalerInvoice(input: {
  month: string;
  partner: BillingPartner | undefined;
  partnerId: string;
  sales: BillingSaleLine[];
  returns: BillingReturnLine[];
  suppliers: BillingSupplier[];
  unshippedOrders: BillingUnshippedOrder[];
}): BillingDocumentDraft {
  const issues: BillingIssue[] = [];
  const lines: BillingDocumentLine[] = [];
  const sales = [...input.sales].sort(compareSales);
  const returns = [...input.returns].sort(compareReturns);
  let missingSnapshotCount = 0;

  for (const sale of sales) {
    const taxRatePercent = toTaxRatePercent(sale.taxRate);

    if (sale.unitPrice === null || taxRatePercent === null) {
      missingSnapshotCount += 1;
      continue;
    }

    const unitPriceMilli = yenToCents(sale.unitPrice) * 10;

    lines.push({
      kind: "sale",
      description: truncateDescription(`${sale.orderNo} ${sale.productName}`),
      salesDate: sale.arrivalDate || null,
      qty: sale.qty,
      unitPriceMilli,
      taxRatePercent,
      amount: predictFreeeLineAmount(sale.qty, unitPriceMilli),
    });
  }

  for (const returned of returns) {
    const taxRatePercent = toTaxRatePercent(returned.taxRate);

    if (taxRatePercent === null) {
      missingSnapshotCount += 1;
      continue;
    }

    const unitPriceMilli = yenToCents(returned.unitPrice) * 10;

    lines.push({
      kind: "return",
      description: truncateDescription(`返品 ${returned.slipNo} ${returned.productName}`),
      salesDate: returned.slipDate || null,
      qty: -returned.qty,
      unitPriceMilli,
      taxRatePercent,
      amount: predictFreeeLineAmount(-returned.qty, unitPriceMilli),
    });
  }

  if (missingSnapshotCount > 0) {
    issues.push({
      code: "missing_snapshot",
      severity: "block",
      message: `単価または税率の控えが無い明細が${missingSnapshotCount}行あります。受注の確定状態と商品マスタを確認してください。`,
    });
  }

  issues.push(...collectReturnIssues(returns, input.suppliers, input.partnerId));
  issues.push(...collectPartnerIssues(input.partner, { requirePaymentTerms: true }));
  issues.push(...collectTaxRateIssues(lines));

  const partnerSupplierIds = new Set(
    input.suppliers
      .filter((supplier) => supplier.billingPartnerId === input.partnerId)
      .map((supplier) => supplier.id),
  );
  const unshipped = input.unshippedOrders.filter((order) => partnerSupplierIds.has(order.supplierId));

  if (unshipped.length > 0) {
    issues.push(buildUnshippedIssue(unshipped));
  }

  return finalizeDocument({
    kind: "wholesaler_invoice",
    month: input.month,
    billingPartnerId: input.partnerId,
    clientId: null,
    partnerName: input.partner?.name ?? "（請求先が見つかりません）",
    lines,
    issues,
  });
}

function buildMakerDocuments(input: {
  month: string;
  clientId: string;
  client: BillingClient | undefined;
  partner: BillingPartner | undefined;
  sales: BillingSaleLine[];
  returns: BillingReturnLine[];
  minimumFeeApplies: boolean;
  unshippedOrders: BillingUnshippedOrder[];
}): { summary: ClientMonthSummary; documents: BillingDocumentDraft[] } {
  const summary = summarizeClientMonth({
    clientId: input.clientId,
    sales: input.sales,
    returns: input.returns,
    minimumFeeApplies: input.minimumFeeApplies,
  });
  const partnerName = input.partner?.name ?? input.client?.name ?? "（メーカーが見つかりません）";
  const partnerIssues = collectPartnerIssues(input.partner, { requirePaymentTerms: false });
  const documents: BillingDocumentDraft[] = [];

  if (input.sales.length > 0 || input.returns.length > 0) {
    const issues: BillingIssue[] = [...partnerIssues];
    const missingSnapshotCount = input.sales.filter(
      (sale) =>
        sale.unitPrice === null ||
        sale.retailPrice === null ||
        sale.fbpFeeRate === null ||
        toTaxRatePercent(sale.taxRate) === null,
    ).length;

    if (missingSnapshotCount > 0) {
      issues.push({
        code: "missing_snapshot",
        severity: "block",
        message: `下代・上代・手数料率・税率の控えが無い明細が${missingSnapshotCount}行あります。受注の確定状態と商品マスタを確認してください。`,
      });
    }

    const lines = missingSnapshotCount > 0 ? [] : buildPurchaseOrderLines(input.sales, input.returns);

    issues.push(...collectTaxRateIssues(lines));

    if (input.unshippedOrders.length > 0) {
      issues.push(buildUnshippedIssue(input.unshippedOrders));
    }

    documents.push(
      finalizeDocument({
        kind: "maker_purchase_order",
        month: input.month,
        billingPartnerId: input.client?.billingPartnerId ?? null,
        clientId: input.clientId,
        partnerName,
        lines,
        issues,
      }),
    );
  }

  if (summary.minimumFeeShortfall > 0) {
    documents.push(
      finalizeDocument({
        kind: "minimum_fee_invoice",
        month: input.month,
        billingPartnerId: input.client?.billingPartnerId ?? null,
        clientId: input.clientId,
        partnerName,
        lines: [
          {
            kind: "fee",
            // 経理が手で作ってきた請求書の書き方（「11月分最低保証金」）に合わせる。差額だけの月も同じ名前にする。
            description: `${Number(input.month.slice(5, 7))}月分最低保証金`,
            salesDate: null,
            qty: 1,
            unitPriceMilli: summary.minimumFeeShortfall * 1000,
            taxRatePercent: MINIMUM_FEE_TAX_RATE_PERCENT,
            amount: summary.minimumFeeShortfall,
          },
        ],
        issues: [...partnerIssues],
      }),
    );
  }

  return { summary, documents };
}

type PurchaseOrderGroup = {
  kind: "sale" | "return";
  jan: string;
  productName: string;
  taxRatePercent: number;
  unitCents: number;
  retailCents: number;
  feeBasisPoints: number;
  qty: number;
};

/**
 * 発注書の行を作る。税率ごとに、商品の行を並べたあと、その税率の合計が
 * 「下代 − 返品 − 手数料」に一致するよう端数調整の行を足す。
 */
function buildPurchaseOrderLines(
  sales: BillingSaleLine[],
  returns: BillingReturnLine[],
): BillingDocumentLine[] {
  const groups = new Map<string, PurchaseOrderGroup>();
  // 税率ごとの「あるべき合計」を出すための集計。
  const targets = new Map<number, { wholesale: number; feeMicro: number }>();

  const addToTarget = (taxRatePercent: number, wholesale: number, feeMicro: number) => {
    const target = targets.get(taxRatePercent) ?? { wholesale: 0, feeMicro: 0 };

    target.wholesale += wholesale;
    target.feeMicro += feeMicro;
    targets.set(taxRatePercent, target);
  };

  const addToGroup = (group: PurchaseOrderGroup) => {
    const key = [
      group.kind,
      group.taxRatePercent,
      group.jan,
      group.unitCents,
      group.retailCents,
      group.feeBasisPoints,
    ].join("|");
    const existing = groups.get(key);

    if (existing) {
      existing.qty += group.qty;
    } else {
      groups.set(key, group);
    }
  };

  for (const sale of sales) {
    const taxRatePercent = toTaxRatePercent(sale.taxRate);

    if (
      taxRatePercent === null ||
      sale.unitPrice === null ||
      sale.retailPrice === null ||
      sale.fbpFeeRate === null
    ) {
      continue;
    }

    addToTarget(
      taxRatePercent,
      saleWholesaleAmount(sale.unitPrice, sale.qty),
      feeMicroYen(sale.retailPrice, sale.qty, sale.fbpFeeRate),
    );
    addToGroup({
      kind: "sale",
      jan: sale.jan,
      productName: sale.productName,
      taxRatePercent,
      unitCents: yenToCents(sale.unitPrice),
      retailCents: yenToCents(sale.retailPrice),
      feeBasisPoints: rateToBasisPoints(sale.fbpFeeRate),
      qty: sale.qty,
    });
  }

  for (const returned of returns) {
    const taxRatePercent = toTaxRatePercent(returned.taxRate);

    if (taxRatePercent === null) {
      continue;
    }

    addToTarget(
      taxRatePercent,
      -saleWholesaleAmount(returned.unitPrice, returned.qty),
      -feeMicroYen(returned.retailPrice, returned.qty, returned.fbpFeeRate),
    );
    addToGroup({
      kind: "return",
      jan: returned.jan,
      productName: returned.productName,
      taxRatePercent,
      unitCents: yenToCents(returned.unitPrice),
      retailCents: yenToCents(returned.retailPrice),
      feeBasisPoints: rateToBasisPoints(returned.fbpFeeRate),
      qty: -returned.qty,
    });
  }

  const feeByTaxRate = allocateFeeByTaxRate(targets);
  const lines: BillingDocumentLine[] = [];
  const taxRates = [...targets.keys()].sort((a, b) => b - a);

  for (const taxRatePercent of taxRates) {
    const groupLines = [...groups.values()]
      .filter((group) => group.taxRatePercent === taxRatePercent)
      .sort(comparePurchaseOrderGroups)
      .map((group): BillingDocumentLine => {
        // 単価 = 下代 − 上代×手数料率。1/1000円までで四捨五入し、残りは端数調整に回す。
        const netMicro = group.unitCents * 10_000 - group.retailCents * group.feeBasisPoints;
        const unitPriceMilli = divideRoundHalfUp(netMicro, 1000);

        return {
          kind: group.kind,
          description: truncateDescription(
            `${group.kind === "return" ? "返品 " : ""}${group.productName}（${group.jan}）`,
          ),
          salesDate: null,
          qty: group.qty,
          unitPriceMilli,
          taxRatePercent,
          amount: predictFreeeLineAmount(group.qty, unitPriceMilli),
        };
      });

    const target = targets.get(taxRatePercent);
    const targetAmount = (target?.wholesale ?? 0) - (feeByTaxRate.get(taxRatePercent) ?? 0);
    const adjustment = targetAmount - groupLines.reduce((total, line) => total + line.amount, 0);

    lines.push(...groupLines);

    if (adjustment !== 0) {
      lines.push({
        kind: "adjustment",
        description: taxRates.length > 1 ? `端数調整（${taxRatePercent}%対象）` : "端数調整",
        salesDate: null,
        qty: 1,
        unitPriceMilli: adjustment * 1000,
        taxRatePercent,
        amount: adjustment,
      });
    }
  }

  return lines;
}

/**
 * 月合計で四捨五入した手数料を、税率ごとに割り振る。
 * 税率ごとの端数は切り捨て、余った円は端数の大きい税率から順に1円ずつ足す。
 */
function allocateFeeByTaxRate(targets: Map<number, { wholesale: number; feeMicro: number }>) {
  const entries = [...targets.entries()].map(([taxRatePercent, target]) => {
    const { quotient, remainder } = floorDivide(target.feeMicro, MICRO);

    return { taxRatePercent, fee: quotient, remainder };
  });
  const totalMicro = entries.reduce(
    (total, entry) => total + (targets.get(entry.taxRatePercent)?.feeMicro ?? 0),
    0,
  );
  let leftover = divideRoundHalfUp(totalMicro, MICRO) - entries.reduce((total, entry) => total + entry.fee, 0);

  entries.sort((a, b) => b.remainder - a.remainder || b.taxRatePercent - a.taxRatePercent);

  for (const entry of entries) {
    if (leftover <= 0) {
      break;
    }

    entry.fee += 1;
    leftover -= 1;
  }

  return new Map(entries.map((entry) => [entry.taxRatePercent, entry.fee]));
}

function finalizeDocument(input: {
  kind: BillingDocumentKind;
  month: string;
  billingPartnerId: string | null;
  clientId: string | null;
  partnerName: string;
  lines: BillingDocumentLine[];
  issues: BillingIssue[];
}): BillingDocumentDraft {
  const baseByTaxRate = new Map<number, number>();

  for (const line of input.lines) {
    baseByTaxRate.set(line.taxRatePercent, (baseByTaxRate.get(line.taxRatePercent) ?? 0) + line.amount);
  }

  const taxBreakdown = [...baseByTaxRate.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([taxRatePercent, amountExcludingTax]) => ({
      taxRatePercent,
      amountExcludingTax,
      tax: predictFreeeTaxAmount(amountExcludingTax, taxRatePercent),
    }));
  const amountExcludingTax = taxBreakdown.reduce((total, entry) => total + entry.amountExcludingTax, 0);
  const taxAmount = taxBreakdown.reduce((total, entry) => total + entry.tax, 0);
  const issues = [...input.issues];

  if (amountExcludingTax < 0) {
    issues.push({
      code: "negative_total",
      severity: "block",
      message: `返品が売上を上回り、金額がマイナス（${amountExcludingTax.toLocaleString("ja-JP")}円）です。返金か翌月での調整かを決めてから、freeeで対応してください。`,
    });
  }

  return {
    kind: input.kind,
    month: input.month,
    billingPartnerId: input.billingPartnerId,
    clientId: input.clientId,
    partnerName: input.partnerName,
    lines: input.lines,
    amountExcludingTax,
    taxBreakdown,
    taxAmount,
    totalAmount: amountExcludingTax + taxAmount,
    issues,
    blocked: issues.some((issue) => issue.severity === "block"),
  };
}

function collectPartnerIssues(
  partner: BillingPartner | undefined,
  options: { requirePaymentTerms: boolean },
): BillingIssue[] {
  if (!partner) {
    return [
      {
        code: "partner_not_linked",
        severity: "block",
        message: "freeeの宛先が設定されていません。「請求・発注」の設定で宛先を紐づけてください。",
      },
    ];
  }

  const issues: BillingIssue[] = [];

  if (partner.freeePartnerId === null) {
    issues.push({
      code: "freee_partner_missing",
      severity: "block",
      message: `「${partner.name}」にfreeeの取引先が紐づいていません。`,
    });
  }

  if (
    options.requirePaymentTerms &&
    (partner.paymentMonthOffset === null || partner.paymentDay === null)
  ) {
    issues.push({
      code: "payment_terms_missing",
      severity: "block",
      message: `「${partner.name}」の入金期日（何か月後の何日）が設定されていません。`,
    });
  }

  return issues;
}

function collectReturnIssues(
  returns: BillingReturnLine[],
  suppliers: BillingSupplier[],
  partnerId: string,
): BillingIssue[] {
  const issues: BillingIssue[] = [];
  const mismatched = returns.filter(
    (returned) =>
      returned.masterWholesalePrice !== undefined &&
      returned.masterWholesalePrice !== null &&
      yenToCents(returned.masterWholesalePrice) !== yenToCents(returned.unitPrice),
  );

  if (mismatched.length > 0) {
    issues.push({
      code: "return_price_mismatch",
      severity: "warn",
      message: `返品伝票の単価が商品マスタの仕切価格と違う明細が${mismatched.length}行あります（伝票番号: ${uniqueJoin(mismatched.map((returned) => returned.slipNo))}）。`,
    });
  }

  const clientsWithSupplier = new Set(
    suppliers
      .filter((supplier) => supplier.billingPartnerId === partnerId)
      .map((supplier) => supplier.clientId),
  );
  const orphaned = returns.filter((returned) => !clientsWithSupplier.has(returned.clientId));

  if (orphaned.length > 0) {
    issues.push({
      code: "return_supplier_missing",
      severity: "warn",
      message: `この問屋との取引が登録されていないメーカーの商品が返品に含まれています（伝票番号: ${uniqueJoin(orphaned.map((returned) => returned.slipNo))}）。返品先の問屋が正しいか確認してください。`,
    });
  }

  return issues;
}

function collectTaxRateIssues(lines: BillingDocumentLine[]): BillingIssue[] {
  const unsupported = [...new Set(lines.map((line) => line.taxRatePercent))].filter(
    (rate) => rate !== 0 && rate !== 8 && rate !== 10,
  );

  if (unsupported.length === 0) {
    return [];
  }

  return [
    {
      code: "unsupported_tax_rate",
      severity: "block",
      message: `freeeで扱えない税率（${unsupported.join("%、")}%）の明細があります。商品マスタの税率を確認してください。`,
    },
  ];
}

function buildUnshippedIssue(orders: BillingUnshippedOrder[]): BillingIssue {
  const orderNos = uniqueJoin(orders.map((order) => order.orderNo));

  return {
    code: "unshipped_orders",
    severity: "warn",
    message: `到着指定日が対象月なのに発送済みになっていない受注が${new Set(orders.map((order) => order.orderNo)).size}件あります（${orderNos}）。この帳票には入っていません。`,
  };
}

/** 下代金額。明細ごとに円未満を切り捨てる（「月次振り込み」画面と同じ）。 */
function saleWholesaleAmount(unitPrice: number, qty: number) {
  return floorDivide(yenToCents(unitPrice) * qty, 100).quotient;
}

/** 手数料（上代×数量×手数料率）を 1/1,000,000 円の整数で返す。 */
function feeMicroYen(retailPrice: number, qty: number, fbpFeeRate: number) {
  return yenToCents(retailPrice) * qty * rateToBasisPoints(fbpFeeRate);
}

/** 0.1 → 10、0.08 → 8。小数でしか表せない税率や控えが無い場合は null。 */
function toTaxRatePercent(taxRate: number | null) {
  if (taxRate === null || !Number.isFinite(taxRate)) {
    return null;
  }

  const basisPoints = rateToBasisPoints(taxRate);

  return basisPoints % 100 === 0 ? basisPoints / 100 : null;
}

function truncateDescription(value: string) {
  return value.length > 255 ? value.slice(0, 255) : value;
}

function uniqueJoin(values: string[]) {
  const unique = [...new Set(values)];

  return unique.length > 5 ? `${unique.slice(0, 5).join("、")} ほか${unique.length - 5}件` : unique.join("、");
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);

  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
}

function compareSales(a: BillingSaleLine, b: BillingSaleLine) {
  return (
    a.arrivalDate.localeCompare(b.arrivalDate) ||
    a.orderNo.localeCompare(b.orderNo, "ja") ||
    a.clientId.localeCompare(b.clientId) ||
    a.lineNo - b.lineNo ||
    a.jan.localeCompare(b.jan)
  );
}

function compareReturns(a: BillingReturnLine, b: BillingReturnLine) {
  return (
    a.slipDate.localeCompare(b.slipDate) ||
    a.slipNo.localeCompare(b.slipNo, "ja") ||
    a.lineNo - b.lineNo ||
    a.jan.localeCompare(b.jan)
  );
}

function comparePurchaseOrderGroups(a: PurchaseOrderGroup, b: PurchaseOrderGroup) {
  // 売上を先に、返品を後に。その中はJAN、単価の順。
  return (
    (a.kind === b.kind ? 0 : a.kind === "sale" ? -1 : 1) ||
    a.jan.localeCompare(b.jan) ||
    a.unitCents - b.unitCents ||
    a.retailCents - b.retailCents ||
    a.feeBasisPoints - b.feeBasisPoints
  );
}

const DOCUMENT_KIND_ORDER: Record<BillingDocumentKind, number> = {
  wholesaler_invoice: 0,
  maker_purchase_order: 1,
  minimum_fee_invoice: 2,
};

function compareDocuments(a: BillingDocumentDraft, b: BillingDocumentDraft) {
  return (
    DOCUMENT_KIND_ORDER[a.kind] - DOCUMENT_KIND_ORDER[b.kind] ||
    a.partnerName.localeCompare(b.partnerName, "ja") ||
    (a.billingPartnerId ?? "").localeCompare(b.billingPartnerId ?? "") ||
    (a.clientId ?? "").localeCompare(b.clientId ?? "")
  );
}
