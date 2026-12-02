import * as XLSX from "xlsx";
import {
  findGenericRowListLayout,
  findRowLabelPivotSheet,
  findStoreProductMatrixLayout,
  inferSelloutRetailer,
  isSkipStoreLabel,
  normalizeHeaderCell as normalizeLayoutHeaderCell,
  parseYearMonthPeriod,
  sheetToRows,
} from "@/lib/sellout-layout";
import type { SelloutImportProfile } from "@/lib/sellout-profiles";
import { selloutImportProfiles } from "@/lib/sellout-profiles";
import type { SelloutLayoutType } from "@/lib/types";

export type ParsedSelloutEntry = {
  periodStart: string;
  periodEnd: string;
  retailer: string;
  storeCode: string;
  storeName: string;
  jan: string;
  productName: string;
  qty: number;
  amount: number;
  stock: number | null;
};

export type ParsedSelloutWorkbook = {
  profileKey: string;
  retailer: string;
  layoutType: SelloutLayoutType;
  periodStart: string;
  periodEnd: string;
  entries: ParsedSelloutEntry[];
};

export function detectSelloutProfile(workbook: XLSX.WorkBook): SelloutImportProfile | null {
  for (const profile of selloutImportProfiles) {
    if (profile.detect(workbook)) {
      return profile;
    }
  }

  return null;
}

export type ParseSelloutOptions = {
  /** アップロードされたファイル名。シートにも明細にも対象月がないとき、ここから月を読む */
  fileName?: string;
  now?: Date;
};

export function parseSelloutWorkbook(
  buffer: ArrayBuffer,
  profile?: SelloutImportProfile,
  options: ParseSelloutOptions = {},
): ParsedSelloutWorkbook {
  const workbook = XLSX.read(buffer, { type: "array", cellDates: true, raw: true });
  const resolvedProfile = profile ?? detectSelloutProfile(workbook);

  if (!resolvedProfile) {
    throw new Error(
      "セルアウトファイルの形式を判別できませんでした。店舗コード／店名と売上数量・売上金額がある一覧か、対応済みチェーン（ロフト・ハンズ・ドン・キホーテ）のファイルか確認してください。",
    );
  }

  if (resolvedProfile.rowLabelPivot) {
    return parseRowLabelPivotWorkbook(workbook, resolvedProfile, options);
  }

  if (resolvedProfile.rowListAutoDetect) {
    return parseAutoRowListWorkbook(workbook, resolvedProfile, options);
  }

  if (resolvedProfile.layoutType === "row-list" && resolvedProfile.rowList) {
    return parseRowListWorkbook(workbook, resolvedProfile);
  }

  if (resolvedProfile.layoutType === "matrix-product-store" && resolvedProfile.matrix) {
    return parseMatrixProductStoreWorkbook(workbook, resolvedProfile);
  }

  if (resolvedProfile.layoutType === "matrix-store-product") {
    return parseStoreProductMatrixWorkbook(workbook, resolvedProfile);
  }

  throw new Error(`プロファイル ${resolvedProfile.profileKey} の設定が不完全です。`);
}

function parseRowListWorkbook(
  workbook: XLSX.WorkBook,
  profile: SelloutImportProfile,
): ParsedSelloutWorkbook {
  const config = profile.rowList!;
  const sheet = resolveSheet(workbook, config.sheetNamePattern);
  const rows = sheetToRows(sheet);
  const headerRowIndex = config.headerRow - 1;
  const headerRow = rows[headerRowIndex] ?? [];
  const columnIndex = buildColumnIndex(headerRow, config.columns);
  const entries: ParsedSelloutEntry[] = [];

  for (let rowIndex = headerRowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? [];
    const storeCode = readCell(row, columnIndex.storeCode);
    const storeName = readCell(row, columnIndex.storeName);
    const jan = parseJanValue(row[columnIndex.jan ?? -1]);

    if (!jan && !storeName && !storeCode) {
      continue;
    }

    if (config.skipStoreCodes?.includes(storeCode)) {
      continue;
    }

    // 店舗CD列がヘッダーなしの形式だとコードで判定できないので、店名の集計行ラベルでも飛ばす
    if (isSkipStoreLabel(storeCode) || isSkipStoreLabel(storeName)) {
      continue;
    }

    const dateValue = readCell(row, columnIndex.date);
    const period = parseYmdDate(dateValue);
    if (!period) {
      continue;
    }

    entries.push({
      periodStart: period,
      periodEnd: period,
      retailer: profile.retailer,
      storeCode,
      storeName,
      jan,
      productName: readCell(row, columnIndex.productName),
      qty: parseIntegerValue(row[columnIndex.qty ?? -1]),
      amount: parseIntegerValue(row[columnIndex.amount ?? -1]),
      stock: parseOptionalIntegerValue(row[columnIndex.stock ?? -1]),
    });
  }

  if (entries.length === 0) {
    throw new Error("セルアウトデータが1件も見つかりませんでした。");
  }

  const periodStart = entries.reduce((min, entry) => (entry.periodStart < min ? entry.periodStart : min), entries[0].periodStart);
  const periodEnd = entries.reduce((max, entry) => (entry.periodEnd > max ? entry.periodEnd : max), entries[0].periodEnd);

  return {
    profileKey: profile.profileKey,
    retailer: profile.retailer,
    layoutType: profile.layoutType,
    periodStart,
    periodEnd,
    entries,
  };
}

function parseMatrixProductStoreWorkbook(
  workbook: XLSX.WorkBook,
  profile: SelloutImportProfile,
): ParsedSelloutWorkbook {
  const config = profile.matrix!;
  const sheet = resolveSheet(workbook, config.sheetNamePattern);
  const rows = sheetToRows(sheet);
  const period = parsePeriodFromMetadata(rows, config.periodPattern);

  if (!period) {
    throw new Error("集計期間を読み取れませんでした。");
  }

  const storeHeaderRow = rows[config.storeHeaderRow - 1] ?? [];
  const metricHeaderRow = rows[config.metricHeaderRow - 1] ?? [];
  const productColumnIndex = buildColumnIndex(metricHeaderRow, config.productColumns);
  const storeBlocks = buildStoreBlocks(storeHeaderRow, metricHeaderRow, config);
  const entries: ParsedSelloutEntry[] = [];

  for (let rowIndex = config.metricHeaderRow; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? [];
    const jan = parseJanValue(row[productColumnIndex.jan ?? -1]);
    const productName = readCell(row, productColumnIndex.productName);

    if (!jan) {
      continue;
    }

    for (const block of storeBlocks) {
      const qty = parseOptionalIntegerValue(row[block.metricIndexes.qty ?? -1]) ?? 0;
      const amount = parseOptionalIntegerValue(row[block.metricIndexes.amount ?? -1]) ?? 0;
      const stock = parseOptionalIntegerValue(row[block.metricIndexes.stock ?? -1]);

      if (qty === 0 && amount === 0 && stock === null) {
        continue;
      }

      entries.push({
        periodStart: period.start,
        periodEnd: period.end,
        retailer: profile.retailer,
        storeCode: "",
        storeName: block.storeName,
        jan,
        productName,
        qty,
        amount,
        stock,
      });
    }
  }

  if (entries.length === 0) {
    throw new Error("セルアウトデータが1件も見つかりませんでした。");
  }

  return {
    profileKey: profile.profileKey,
    retailer: profile.retailer,
    layoutType: profile.layoutType,
    periodStart: period.start,
    periodEnd: period.end,
    entries,
  };
}

function parseStoreProductMatrixWorkbook(
  workbook: XLSX.WorkBook,
  profile: SelloutImportProfile,
): ParsedSelloutWorkbook {
  const layout = findStoreProductMatrixLayout(workbook, profile.storeProduct?.sheetNamePattern);
  if (!layout) {
    throw new Error("店舗×商品のセルアウト表を読み取れませんでした。");
  }

  if (!layout.period) {
    throw new Error("集計期間を読み取れませんでした。");
  }

  // 店舗軸は期間合計しかないので、複数月にまたがるときは月別に分けられる「期間軸」シートを使う
  // （分けないと全額が最終月に計上される）。期間軸は商品別でないため1商品のときだけ。
  // 期間軸がないファイル（7/15〜8/15 のような報告期間）は従来どおり期間合計で取り込む。
  const monthlyEntries =
    layout.period.start.slice(0, 7) !== layout.period.end.slice(0, 7) &&
    layout.productBlocks.length === 1
      ? parseStorePeriodMatrixEntries(workbook, layout.productBlocks[0])
      : null;

  if (monthlyEntries) {
    const retailer =
      profile.retailer ||
      inferSelloutRetailer(
        monthlyEntries.map((entry) => entry.storeName),
        layout.metadataText,
      );

    return {
      profileKey: profile.profileKey,
      retailer,
      layoutType: profile.layoutType,
      periodStart: layout.period.start,
      periodEnd: layout.period.end,
      entries: monthlyEntries.map((entry) => ({ ...entry, retailer })),
    };
  }

  const sheet = workbook.Sheets[layout.sheetName];
  if (!sheet) {
    throw new Error("対象シートが見つかりませんでした。");
  }

  const rows = sheetToRows(sheet);
  const entries: ParsedSelloutEntry[] = [];

  for (let rowIndex = layout.metricRowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? [];
    const storeCode = readCell(row, layout.storeCodeCol ?? undefined);
    const storeName = readCell(row, layout.storeNameCol ?? undefined);

    if (!storeCode && !storeName) {
      continue;
    }

    if (isSkipStoreLabel(storeCode) || isSkipStoreLabel(storeName)) {
      continue;
    }

    for (const block of layout.productBlocks) {
      const qty = parseOptionalIntegerValue(row[block.qtyCol]) ?? 0;
      const amount = parseOptionalIntegerValue(row[block.amountCol ?? -1]) ?? 0;

      if (qty === 0 && amount === 0) {
        continue;
      }

      entries.push({
        periodStart: layout.period.start,
        periodEnd: layout.period.end,
        retailer: profile.retailer,
        storeCode,
        storeName,
        jan: block.jan,
        productName: block.productName,
        qty,
        amount,
        stock: null,
      });
    }
  }

  if (entries.length === 0) {
    throw new Error("セルアウトデータが1件も見つかりませんでした。");
  }

  const retailer =
    profile.retailer ||
    inferSelloutRetailer(
      entries.map((entry) => entry.storeName),
      layout.metadataText,
    );

  return {
    profileKey: profile.profileKey,
    retailer,
    layoutType: profile.layoutType,
    periodStart: layout.period.start,
    periodEnd: layout.period.end,
    entries: entries.map((entry) => ({ ...entry, retailer })),
  };
}

/**
 * 「期間軸」シート（店舗×月：2026/09 売上数量・売上金額 …）を月別の明細にする。
 * 期間軸は商品別に分かれていないため、1商品のファイルでだけ使う。
 */
function parseStorePeriodMatrixEntries(
  workbook: XLSX.WorkBook,
  product: { jan: string; productName: string },
): Omit<ParsedSelloutEntry, "retailer">[] | null {
  const sheetName = workbook.SheetNames.find((name) => /期間軸/.test(name));
  const sheet = sheetName ? workbook.Sheets[sheetName] : undefined;
  if (!sheet) {
    return null;
  }

  const rows = sheetToRows(sheet);
  for (let headerRowIndex = 0; headerRowIndex < Math.min(rows.length, 20); headerRowIndex += 1) {
    const headerRow = rows[headerRowIndex] ?? [];
    const headerKeys = headerRow.map((cell) => normalizeLayoutHeaderCell(cell));
    const storeCodeCol = headerKeys.findIndex((key) => key === "店舗コード");
    const storeNameCol = headerKeys.findIndex((key) => key === "店舗名");
    if (storeCodeCol < 0 && storeNameCol < 0) {
      continue;
    }

    const metricRow = rows[headerRowIndex + 1] ?? [];
    const monthBlocks: Array<{ period: { start: string; end: string }; qtyCol: number; amountCol: number }> = [];
    headerRow.forEach((cell, columnIndex) => {
      const match = String(cell ?? "").normalize("NFKC").trim().match(/^(\d{4})[/年.-](\d{1,2})月?$/);
      if (!match) {
        return;
      }

      const period = parseYearMonthPeriod(`${match[1]}-${match[2].padStart(2, "0")}`);
      const qtyLabel = normalizeLayoutHeaderCell(metricRow[columnIndex]);
      const amountLabel = normalizeLayoutHeaderCell(metricRow[columnIndex + 1]);
      if (period && qtyLabel.includes("数量") && amountLabel.includes("金額")) {
        monthBlocks.push({ period, qtyCol: columnIndex, amountCol: columnIndex + 1 });
      }
    });

    if (monthBlocks.length === 0) {
      continue;
    }

    const entries: Omit<ParsedSelloutEntry, "retailer">[] = [];
    for (let rowIndex = headerRowIndex + 2; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex] ?? [];
      const storeCode = readCell(row, storeCodeCol >= 0 ? storeCodeCol : undefined);
      const storeName = readCell(row, storeNameCol >= 0 ? storeNameCol : undefined);
      if ((!storeCode && !storeName) || isSkipStoreLabel(storeCode) || isSkipStoreLabel(storeName)) {
        continue;
      }

      for (const block of monthBlocks) {
        const qty = parseOptionalIntegerValue(row[block.qtyCol]) ?? 0;
        const amount = parseOptionalIntegerValue(row[block.amountCol]) ?? 0;
        if (qty === 0 && amount === 0) {
          continue;
        }

        entries.push({
          periodStart: block.period.start,
          periodEnd: block.period.end,
          storeCode,
          storeName,
          jan: product.jan,
          productName: product.productName,
          qty,
          amount,
          stock: null,
        });
      }
    }

    return entries.length > 0 ? entries : null;
  }

  return null;
}

type PivotRow = { label: string; qty: number; amount: number };

const MONTH_UNREADABLE_MESSAGE =
  "対象月を読み取れませんでした。ファイル名かシート名を「2026年9月」のように月が分かる名前にしてください。";

/**
 * シート名やファイル名（「9月」「2026年9月」「26年9月」「2026-09」「202609」など）から対象月の期間を求める。
 * 年がなければ今日以前の直近の該当月とみなす。
 */
export function resolvePivotMonthPeriod(label: string, now = new Date()) {
  const text = label.normalize("NFKC");
  const withYear =
    text.match(/(?<!\d)(\d{4})年\s*(\d{1,2})月/) ??
    text.match(/(?<!\d)(\d{2})年\s*(\d{1,2})月/) ??
    text.match(/(?<!\d)(20\d{2})[-_.\/](\d{1,2})(?!\d)(?![-_.\/]\d)/) ??
    text.match(/(?<!\d)(20\d{2})(0[1-9]|1[0-2])(?!\d)/);
  const monthOnly = withYear ? null : text.match(/(?<!\d)(\d{1,2})月/);
  const monthText = withYear?.[2] ?? monthOnly?.[1];
  if (!monthText) {
    return null;
  }

  const month = Number(monthText);
  if (month < 1 || month > 12) {
    return null;
  }

  let year = now.getFullYear();
  if (withYear) {
    year = withYear[1].length === 2 ? 2000 + Number(withYear[1]) : Number(withYear[1]);
  } else if (month > now.getMonth() + 1) {
    year -= 1;
  }

  return parseYearMonthPeriod(`${year}-${String(month).padStart(2, "0")}`);
}

/** 拡張子を除いたファイル名から対象月を求める */
function resolveFileNameMonthPeriod(options: ParseSelloutOptions) {
  const baseName = (options.fileName ?? "").replace(/\.[A-Za-z0-9]+$/, "");
  return baseName ? resolvePivotMonthPeriod(baseName, options.now) : null;
}

function parseRowLabelPivotWorkbook(
  workbook: XLSX.WorkBook,
  profile: SelloutImportProfile,
  options: ParseSelloutOptions,
): ParsedSelloutWorkbook {
  const layout = findRowLabelPivotSheet(workbook);
  if (!layout) {
    throw new Error("ピボット形式のセルアウト表を読み取れませんでした。");
  }

  const period =
    resolvePivotMonthPeriod(layout.sheetName, options.now) ?? resolveFileNameMonthPeriod(options);
  if (!period) {
    throw new Error(MONTH_UNREADABLE_MESSAGE);
  }

  const sheet = workbook.Sheets[layout.sheetName];
  if (!sheet) {
    throw new Error("対象シートが見つかりませんでした。");
  }

  const rows = sheetToRows(sheet);
  const dataRows: PivotRow[] = [];
  let grandTotal: PivotRow | null = null;

  for (let rowIndex = layout.headerRowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? [];
    const label = readCell(row, layout.labelCol);
    const qty = parseOptionalIntegerValue(row[layout.qtyCol]);
    const amount = parseOptionalIntegerValue(row[layout.amountCol]);

    if (!label || label === "(空白)" || (qty === null && amount === null)) {
      continue;
    }

    const resolved = { label, qty: qty ?? 0, amount: amount ?? 0 };
    if (normalizeLayoutHeaderCell(label) === "総計") {
      grandTotal = resolved;
      continue;
    }

    if (isSkipStoreLabel(label) || (resolved.qty === 0 && resolved.amount === 0)) {
      continue;
    }

    dataRows.push(resolved);
  }

  if (dataRows.length === 0) {
    throw new Error("セルアウトデータが1件も見つかりませんでした。");
  }

  const storeEntries =
    tryParseNestedPivotRows(dataRows, grandTotal) ?? parseFlatPivotRows(dataRows, grandTotal);

  const entries: ParsedSelloutEntry[] = storeEntries.map((item) => ({
    periodStart: period.start,
    periodEnd: period.end,
    retailer: profile.retailer,
    storeCode: "",
    storeName: item.storeName,
    jan: "",
    productName: item.productName,
    qty: item.qty,
    amount: item.amount,
    stock: null,
  }));

  return {
    profileKey: profile.profileKey,
    retailer: profile.retailer,
    layoutType: profile.layoutType,
    periodStart: period.start,
    periodEnd: period.end,
    entries,
  };
}

type PivotStoreEntry = { storeName: string; productName: string; qty: number; amount: number };

/**
 * ピボットの「店舗行 → その店舗の商品行（数量・金額の合計が店舗行と一致）」の入れ子を復元する。
 * 構造が合わなければ null（フラットな店舗一覧として扱う）。
 */
function tryParseNestedPivotRows(
  rows: PivotRow[],
  grandTotal: PivotRow | null,
): PivotStoreEntry[] | null {
  const result: PivotStoreEntry[] = [];
  let storeQtyTotal = 0;
  let storeAmountTotal = 0;
  let index = 0;

  while (index < rows.length) {
    const store = rows[index];
    index += 1;

    let qtySum = 0;
    let amountSum = 0;
    const products: PivotRow[] = [];

    while (index < rows.length && (qtySum < store.qty || amountSum < store.amount)) {
      const product = rows[index];
      qtySum += product.qty;
      amountSum += product.amount;
      products.push(product);
      index += 1;
    }

    if (products.length === 0 || qtySum !== store.qty || amountSum !== store.amount) {
      return null;
    }

    storeQtyTotal += store.qty;
    storeAmountTotal += store.amount;
    products.forEach((product) => {
      result.push({
        storeName: store.label.trim(),
        productName: product.label.trim(),
        qty: product.qty,
        amount: product.amount,
      });
    });
  }

  if (grandTotal && (storeQtyTotal !== grandTotal.qty || storeAmountTotal !== grandTotal.amount)) {
    return null;
  }

  return result;
}

/** 店舗だけが並ぶフラットなピボット。総計行があれば合計の整合を確認する。 */
function parseFlatPivotRows(rows: PivotRow[], grandTotal: PivotRow | null): PivotStoreEntry[] {
  if (grandTotal) {
    const qtyTotal = rows.reduce((sum, row) => sum + row.qty, 0);
    const amountTotal = rows.reduce((sum, row) => sum + row.amount, 0);
    if (qtyTotal !== grandTotal.qty || amountTotal !== grandTotal.amount) {
      throw new Error(
        "ピボット表の構造を読み取れませんでした。店舗別（または店舗別×商品別）の集計になっているか確認してください。",
      );
    }
  }

  return rows.map((row) => ({
    storeName: row.label.trim(),
    productName: "",
    qty: row.qty,
    amount: row.amount,
  }));
}

/** 商品名からJANを引くためのキー（全半角・空白・大文字小文字の揺れを吸収） */
export function normalizeSelloutProductNameKey(value: string) {
  return value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

function parseAutoRowListWorkbook(
  workbook: XLSX.WorkBook,
  profile: SelloutImportProfile,
  options: ParseSelloutOptions,
): ParsedSelloutWorkbook {
  const layout = findGenericRowListLayout(workbook, profile.rowList?.sheetNamePattern);
  if (!layout) {
    throw new Error("セルアウトの一覧形式を読み取れませんでした。");
  }

  const sheet = workbook.Sheets[layout.sheetName];
  if (!sheet) {
    throw new Error("対象シートが見つかりませんでした。");
  }

  const rows = sheetToRows(sheet);
  const entries: ParsedSelloutEntry[] = [];
  // 日付列も期間の記載もない明細（月次の売上データ照会など）は、シート名・ファイル名の月を使う
  const fallbackPeriod =
    layout.period ??
    resolvePivotMonthPeriod(layout.sheetName, options.now) ??
    resolveFileNameMonthPeriod(options);
  let skippedForMissingPeriod = false;

  for (let rowIndex = layout.headerRowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] ?? [];
    const storeCode = readCell(row, layout.columns.storeCode);
    const storeName = readCell(row, layout.columns.storeName);
    const jan = parseJanValue(row[layout.columns.jan ?? -1]);

    if (!jan) {
      continue;
    }

    if (isSkipStoreLabel(storeCode) || isSkipStoreLabel(storeName)) {
      continue;
    }

    const dateCell = row[layout.columns.date ?? -1];
    const yearMonth = parseYearMonthPeriod(String(dateCell ?? ""));
    const rowDate = parseFlexibleDate(dateCell);
    const periodStart = yearMonth?.start || rowDate || fallbackPeriod?.start || "";
    const periodEnd = yearMonth?.end || rowDate || fallbackPeriod?.end || periodStart;

    if (!periodStart) {
      skippedForMissingPeriod = true;
      continue;
    }

    const qty = parseIntegerValue(row[layout.columns.qty ?? -1]);
    const amount = parseIntegerValue(row[layout.columns.amount ?? -1]);
    if (qty === 0 && amount === 0) {
      continue;
    }

    entries.push({
      periodStart,
      periodEnd,
      retailer: profile.retailer,
      storeCode,
      storeName,
      jan,
      productName: readCell(row, layout.columns.productName),
      qty,
      amount,
      stock: parseOptionalIntegerValue(row[layout.columns.stock ?? -1]),
    });
  }

  if (entries.length === 0) {
    throw new Error(
      skippedForMissingPeriod
        ? MONTH_UNREADABLE_MESSAGE
        : "セルアウトデータが1件も見つかりませんでした。",
    );
  }

  const retailer =
    profile.retailer ||
    inferSelloutRetailer(
      entries.map((entry) => entry.storeName),
      layout.metadataText,
    );
  const periodStart = entries.reduce(
    (min, entry) => (entry.periodStart < min ? entry.periodStart : min),
    entries[0].periodStart,
  );
  const periodEnd = entries.reduce(
    (max, entry) => (entry.periodEnd > max ? entry.periodEnd : max),
    entries[0].periodEnd,
  );

  return {
    profileKey: profile.profileKey,
    retailer,
    layoutType: profile.layoutType,
    periodStart,
    periodEnd,
    entries: entries.map((entry) => ({ ...entry, retailer })),
  };
}

function parseFlexibleDate(value: string | number | Date | null | undefined) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return formatIsoDate(value);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    const digits = String(Math.trunc(value));
    if (digits.length === 8) {
      return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
    }
  }

  const text = String(value ?? "").trim();
  const ymd = parseYmdDate(text);
  if (ymd) {
    return ymd;
  }

  const match = text.normalize("NFKC").match(/^(\d{4})[.\/-](\d{1,2})[.\/-](\d{1,2})$/);
  if (!match) {
    return "";
  }

  return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
}

function formatIsoDate(value: Date) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function resolveSheet(workbook: XLSX.WorkBook, sheetNamePattern?: RegExp) {
  const sheetName = sheetNamePattern
    ? workbook.SheetNames.find((name) => sheetNamePattern.test(name))
    : workbook.SheetNames.find((name) => workbook.Sheets[name]);

  if (!sheetName) {
    throw new Error("対象シートが見つかりませんでした。");
  }

  const sheet = workbook.Sheets[sheetName];
  if (!sheet) {
    throw new Error("対象シートが見つかりませんでした。");
  }

  return sheet;
}

function buildColumnIndex(
  headerRow: (string | number | null)[],
  columns: Record<string, string | undefined>,
) {
  const normalizedHeaders = headerRow.map((cell, index) => ({
    index,
    key: normalizeHeaderCell(cell),
  }));

  const result: Record<string, number> = {};

  Object.entries(columns).forEach(([field, header]) => {
    if (!header) {
      return;
    }

    if (header === "__first_column__") {
      result[field] = 0;
      return;
    }

    const normalizedHeader = normalizeHeaderCell(header);
    const matched = normalizedHeaders.find((item) => item.key === normalizedHeader);
    if (matched) {
      result[field] = matched.index;
    }
  });

  return result;
}

type StoreBlock = {
  storeName: string;
  metricIndexes: Partial<Record<"qty" | "amount" | "stock", number>>;
};

function buildStoreBlocks(
  storeHeaderRow: (string | number | null)[],
  metricHeaderRow: (string | number | null)[],
  config: NonNullable<SelloutImportProfile["matrix"]>,
): StoreBlock[] {
  const blocks: StoreBlock[] = [];
  const metrics = config.metricsPerStore;
  const step = metrics.length;

  for (let columnIndex = config.storeColumnStart; columnIndex < storeHeaderRow.length; columnIndex += step) {
    const storeName = String(storeHeaderRow[columnIndex] ?? "").trim();
    if (!storeName || config.skipStores?.includes(storeName)) {
      continue;
    }

    const metricIndexes: StoreBlock["metricIndexes"] = {};
    metrics.forEach((metric, offset) => {
      metricIndexes[metric] = columnIndex + offset;
    });

    const metricLabels = metrics.map((metric, offset) =>
      normalizeHeaderCell(metricHeaderRow[columnIndex + offset]),
    );

    if (!metricLabels.includes("売上数") && !metricLabels.includes("売上額")) {
      continue;
    }

    blocks.push({ storeName, metricIndexes });
  }

  return blocks;
}

function parsePeriodFromMetadata(
  rows: (string | number | null)[][],
  pattern: RegExp,
): { start: string; end: string } | null {
  for (const row of rows.slice(0, 20)) {
    for (const cell of row) {
      const text = String(cell ?? "");
      const match = text.match(pattern);
      if (!match) {
        continue;
      }

      return {
        start: `${match[1]}-${match[2]}-${match[3]}`,
        end: `${match[4]}-${match[5]}-${match[6]}`,
      };
    }
  }

  return null;
}

function readCell(row: (string | number | null)[], columnIndex: number | undefined) {
  if (columnIndex === undefined || columnIndex < 0) {
    return "";
  }

  return String(row[columnIndex] ?? "").trim();
}

function normalizeHeaderCell(value: string | number | null | undefined) {
  return String(value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
}

function parseJanValue(value: string | number | null | undefined) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }

  const trimmed = String(value ?? "").trim();
  if (!trimmed || trimmed === "_") {
    return "";
  }

  if (/^\d+(\.\d+)?e\+\d+$/i.test(trimmed)) {
    return String(Math.trunc(Number(trimmed)));
  }

  return trimmed.replace(/\D/g, "").length >= 8 ? trimmed.replace(/\s+/g, "") : "";
}

function parseYmdDate(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length !== 8) {
    return "";
  }

  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

function parseIntegerValue(value: string | number | null | undefined) {
  return parseOptionalIntegerValue(value) ?? 0;
}

function parseOptionalIntegerValue(value: string | number | null | undefined) {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  const trimmed = String(value).trim();
  if (!trimmed || trimmed === "_" || trimmed === "-") {
    return null;
  }

  const normalized = trimmed.replace(/,/g, "").replace(/\s+/g, "");
  if (!/^-?\d+$/.test(normalized)) {
    return null;
  }

  return Number(normalized);
}

export function summarizeSelloutEntries(
  entries: Array<Pick<ParsedSelloutEntry, "storeCode" | "storeName" | "qty" | "amount" | "jan">>,
) {
  const storeKeys = new Set(entries.map((entry) => entry.storeCode || entry.storeName));
  return {
    entryCount: entries.length,
    storeCount: storeKeys.size,
    totalQty: entries.reduce((sum, entry) => sum + entry.qty, 0),
    totalAmount: entries.reduce((sum, entry) => sum + entry.amount, 0),
    jans: [...new Set(entries.map((entry) => entry.jan).filter(Boolean))],
  };
}
