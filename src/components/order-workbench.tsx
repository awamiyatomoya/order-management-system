"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Copy, ListFilter, LoaderCircle, Search, Trash2, TriangleAlert } from "lucide-react";
import Papa from "papaparse";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import * as XLSXStyle from "xlsx-js-style";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FileUploadButton, UploadStatus } from "@/components/file-upload-button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  buildCooolaCsv,
  buildCooolaExportFileName,
} from "@/lib/cooola-export";
import { parseDeliveryDestinationSpreadsheet } from "@/lib/delivery-destination-import";
import type { DeliveryDestination } from "@/lib/delivery-destination-master";
import {
  getDeliveryDestinationStorageKey,
  mergeDeliveryDestinations,
} from "@/lib/delivery-destination-master";
import {
  calculateLineAmount,
  buildImportDraft,
  confirmOrderWithPayoutFee,
} from "@/lib/import-orders";
import { parsePdfOrderText } from "@/lib/pdf-order-parser";
import {
  applyStoreNamesToOrders,
  extractUnknownStoreCandidates,
  formatOrderStoreDisplayName,
  getOrderDisplayReviewReasons,
  getOrderStoreName,
  getSuggestedStoreNameFromMemo,
  needsStoreConfirmation,
  normalizeStoreMatchText,
  ORDER_STORE_NONE,
  shouldShowOrderNeedsReviewBadge,
  STORE_SKIP_CONFIRMATION_MESSAGE,
} from "@/lib/store-matching";
import { supplierMappings } from "@/lib/supplier-mappings";
import { StoreIntroductionPanel } from "@/components/store-introduction-panel";
import { PosSellingStoresSection } from "@/components/pos-selling-stores-section";
import { BillingPanel } from "@/components/billing-panel";
import { PayoutReturnsNote } from "@/components/payout-returns-note";
import { ReturnsPanel } from "@/components/returns-panel";
import { SelloutFilesPanel } from "@/components/sellout-files-panel";
import { SelloutPanel } from "@/components/sellout-panel";
import { SidebarAuth } from "@/components/sidebar-auth";
import {
  AUTH_PERMISSION_DENIED_MESSAGE,
  canUseFeature,
  workbenchScopeToFeature,
  type AuthPermissions,
} from "@/lib/auth-permissions";
import { getCurrentAuthUser } from "@/lib/supabase/auth-actions";
import {
  productMasterExtraFields,
  type ProductMasterExtraKey,
} from "@/lib/product-master-fields";
import {
  createOrderFileDownloadUrl,
  saveBlockedImport,
  saveImportedOrders,
  uploadOrderFile,
} from "@/lib/supabase/import-actions";
import { saveClient, updateClient } from "@/lib/supabase/client-actions";
import {
  confirmOrderInSupabase,
  deleteOrderInSupabase,
  markOrderCheckedInSupabase,
  markOrderShippedInSupabase,
  undoOrderConfirmationInSupabase,
  updateOrderArrivalDueDateInSupabase,
  updateOrderStoreNameInSupabase,
} from "@/lib/supabase/order-actions";
import { saveDeliveryDestination } from "@/lib/supabase/delivery-destination-actions";
import {
  filterStoreLocations,
  groupStoreLocationsByChain,
  type StoreLocationRecord,
} from "@/lib/store-location-groups";
import type { OrderWorkbenchInitialData } from "@/lib/supabase/read-order-data";
import { readStoreLocationRecords, type OfficialStoreChainName } from "@/lib/supabase/store-location-actions";
import { isOfficialStoreChainName } from "@/lib/official-chain-store-masters";
import {
  deleteProduct,
  fetchProductMasterProducts,
  fetchProductsForProductMasterImport,
  saveProduct,
  uploadProductImage,
} from "@/lib/supabase/product-actions";
import { saveStore } from "@/lib/supabase/store-actions";
import type {
  Client,
  DeletionLog,
  ImportBatch,
  ImportError,
  Order,
  Product,
  Store,
  Supplier,
} from "@/lib/types";
import { resolveProductPayoutRate, calculatePayoutRateFromPrices, isValidPayoutRate } from "@/lib/payout-rate";
import { buildPayoutLineRows, normalizeMonthValue, summarizePayoutLines } from "@/lib/payout-summary";
import { filterImportBatchesForOrderFiles } from "@/lib/import-batch-display";
import { createId } from "@/lib/uuid";
import {
  readSelectedClientId,
  readShowEndedClients,
  resolveSelectedClientId,
  writeSelectedClientId,
  writeShowEndedClients,
} from "@/lib/selected-client-storage";
import { clientHiddenFromMonth, filterActiveClients, isClientEnded } from "@/lib/client-contract";
import { jstCurrentMonth } from "@/lib/business-days";

type ProductForm = {
  jan: string;
  internalSku: string;
  cooolaCode: string;
  name: string;
  wholesalePrice: string;
  taxRate: string;
  retailPrice: string;
  payoutRate: string;
  memo: string;
  productImagePath: string;
  productImageUrl: string;
} & Record<ProductMasterExtraKey, string>;

type ProductMasterDraft = ProductForm & {
  originalJan: string;
  originalClientId: string;
};

type ClientMasterDraft = {
  id: string;
  name: string;
  fbpFeeRate: string;
  /** 契約終了月（YYYY-MM）。空なら契約中。 */
  contractEndMonth: string;
};

type DeliveryDestinationForm = {
  code: string;
  wholesalerName: string;
  name: string;
  postalCode: string;
  address1: string;
  address2: string;
  address3: string;
  tel: string;
  aliases: string;
};

type DeliveryDestinationMasterDraft = DeliveryDestinationForm & {
  originalCode: string;
  originalWholesalerName: string;
};

type StoreForm = {
  name: string;
  aliases: string;
};

type StoreMasterDraft = StoreForm & {
  id: string;
};

type PendingImport = {
  rows: Record<string, unknown>[];
  fileName: string;
  fileStoragePath?: string;
  fileStorageUrl?: string;
  missingJans: string[];
};

type UploadedOrderFile = {
  path?: string;
  url?: string;
};

type ParsedProductMasterExcel = {
  products: Array<{
    product: Product;
    previousJan?: string;
  }>;
  errors: string[];
};

type WorkbenchView =
  | "orders"
  | "clients"
  | "products"
  | "deliveryDestinations"
  | "stores"
  | "orderFiles"
  | "payouts"
  | "sellIn"
  | "sellOut"
  | "sellOutFiles"
  | "history"
  | "storeIntroductions"
  | "billing"
  | "returns";

type OrderPeriodFilter = "all" | "thisMonth" | "lastMonth" | "custom";

type SellInRow = {
  date: string;
  storeName: string;
  jan: string;
  productName: string;
  orderCount: number;
  qty: number;
  wholesaleAmount: number | null;
  retailAmount: number | null;
  hasIssue: boolean;
};

type SellInChartRow = {
  label: string;
  qty: number;
  wholesaleAmount: number | null;
  retailAmount: number | null;
};

type FileReadResult =
  | {
      type: "rows";
      rows: Record<string, unknown>[];
    }
  | {
      type: "pdf";
      extractionMethod: "pdf-text" | "ocr" | "mac-vision" | "cloud-vision";
      confidence?: number;
      pages: number;
      text: string;
    };

function getInitialSelection(
  initialData: OrderWorkbenchInitialData,
  currentMonth: string,
  preferredClientId?: string,
) {
  const clientId = resolveSelectedClientId(filterActiveClients(initialData.clients, currentMonth), {
    urlClientId: preferredClientId,
  });
  const firstSupplier = initialData.suppliers.find((supplier) => supplier.clientId === clientId);

  return {
    clientId,
    supplierId: firstSupplier?.id ?? "",
  };
}

const emptyProductForm: ProductForm = {
  jan: "",
  internalSku: "",
  cooolaCode: "",
  name: "",
  wholesalePrice: "",
  taxRate: "0.1",
  retailPrice: "",
  payoutRate: "",
  memo: "",
  productImagePath: "",
  productImageUrl: "",
  ...createEmptyProductMasterExtraForm(),
};

const emptyDeliveryDestinationForm: DeliveryDestinationForm = {
  code: "",
  wholesalerName: "",
  name: "",
  postalCode: "",
  address1: "",
  address2: "",
  address3: "",
  tel: "",
  aliases: "",
};
const emptyStoreForm: StoreForm = {
  name: "",
  aliases: "",
};
const defaultSupplierMappingKey = "sample-cosme-wholesale";
const masterPageSize = 50;
const taxRateOptions = [
  { label: "10%", value: "0.1" },
  { label: "8%", value: "0.08" },
  { label: "0%", value: "0" },
];

type ProductFormFieldKey = keyof ProductForm;

type ProductFormField = {
  key: ProductFormFieldKey;
  label: string;
  description?: string;
  required?: boolean;
  input?: "text" | "textarea" | "taxRate" | "image" | "volumeUnit" | "computed";
};

const unitVolumeUnitOptions = [
  { label: "mL", value: "mL" },
  { label: "g", value: "g" },
  { label: "粒", value: "粒" },
  { label: "袋", value: "袋" },
];

type ProductFormSection = {
  title: string;
  fields: ProductFormField[];
};

const productFormSections: ProductFormSection[] = [
  {
    title: "基本情報",
    fields: [
      { key: "formalProductName", label: "正式商品名", description: "正式な商品名です。" },
      { key: "name", label: "商品名：漢字", required: true, description: "漢字表記の商品名" },
      {
        key: "csvExportProductName",
        label: "CSV出力用商品名",
        description: "メーカー向けCSVの「商品名」に出力する名称です。未設定の場合は「商品名：漢字」を使います。",
      },
      { key: "productNameKana", label: "商品名：カタカナ", description: "カタカナ表記の商品名" },
      { key: "manufacturerCode", label: "製造メーカーコード", description: "GS1事業者コード" },
      { key: "manufacturerName", label: "製造メーカー名" },
      { key: "jan", label: "JANコード", required: true },
    ],
  },
  {
    title: "価格情報",
    fields: [
      { key: "taxRate", label: "消費税率区分", description: "リストから選択（0% / 8% / 10%）", input: "taxRate" },
      { key: "wholesalePrice", label: "仕切価格", required: true, description: "販売先（問屋）への商品の仕入れ代金" },
      { key: "referenceRetailPrice", label: "参考売価", description: "定価と同じ" },
      { key: "retailPrice", label: "定価", required: true, description: "メーカーがあらかじめ販売価格として指定した価格" },
      {
        key: "payoutRate",
        label: "掛け率",
        description: "仕切価格 ÷ 定価 で自動算出されます。",
        input: "computed",
      },
    ],
  },
  {
    title: "入数・サイズ",
    fields: [
      { key: "purchaseLotQuantity", label: "仕入れ入数", description: "バンドル留めをして納品する際の入数" },
      { key: "salesLotQuantity", label: "販売入数", description: "1ケース内の入数" },
      { key: "minimumOrderUnit", label: "最低発注単位", description: "メーカーや卸が設定する最小の受注数量" },
      { key: "caseGtin", label: "ケースGTIN", description: "国際的な商品識別コード（GTIN）。未設定の場合は「なし」と入力" },
      { key: "unitWidthMm", label: "バラ幅（mm）", description: "商品1つあたりの幅" },
      { key: "unitHeightMm", label: "バラ高さ（mm）", description: "商品1つあたりの高さ" },
      { key: "unitDepthMm", label: "バラ奥行（mm）", description: "商品1つあたりの奥行き" },
      {
        key: "unitVolumeL",
        label: "バラ容量",
        description: "数値を入力し、単位（mL・g・粒・袋など）を選んでください。",
        input: "volumeUnit",
      },
      { key: "unitVolumeUnit", label: "バラ容量単位", description: "mL・g・粒・袋から選択" },
      { key: "unitWeightG", label: "バラ重量（g）", description: "1商品あたりの容器を含めた重さ" },
      { key: "caseWidthMm", label: "ケース幅（mm）", description: "1ダンボールあたりの幅" },
      { key: "caseHeightMm", label: "ケース高さ（mm）", description: "1ダンボールあたりの高さ" },
      { key: "caseDepthMm", label: "ケース奥行（mm）", description: "1ダンボールあたりの奥行き" },
      { key: "caseVolumeL", label: "ケース容量（L）", description: "1ダンボールあたりの容量" },
      { key: "caseWeightG", label: "ケース重量（g）", description: "1ダンボールあたりの重さ" },
    ],
  },
  {
    title: "その他",
    fields: [
      {
        key: "receiptProductName",
        label: "レシート表示商品名",
        description: "レシートに印字する略名です。色番は含めてください。半角カナおよび英数文字14文字です。",
      },
      {
        key: "productFeatures",
        label: "商品特徴",
        description:
          "セット商品の場合、【セット内容】は必ず記載。商品説明文の入力も必須です。",
        input: "textarea",
      },
      { key: "productCatchcopy", label: "商品キャッチ", description: "30文字以内" },
      { key: "usageInstructions", label: "使い方", description: "4000文字以内", input: "textarea" },
      {
        key: "usagePrecautions",
        label: "使用上の注意",
        description: "4000文字以内",
        input: "textarea",
      },
      { key: "ingredients", label: "全成分", description: "4000文字以内", input: "textarea" },
      { key: "countryOfOrigin", label: "原産国", description: "国名を日本語で入力" },
      {
        key: "shelfLifeDays",
        label: "使用期限日数(消費期限日数)",
        description: "製品が製造されてから、安全に使用できる期限までの合計日数",
      },
      { key: "hazardousMaterialCategory", label: "危険物区分" },
      { key: "cooolaCode", label: "COOOLa商品コード" },
      { key: "internalSku", label: "内部SKU" },
      { key: "memo", label: "メモ" },
    ],
  },
];

const productMasterListFields = productFormSections.flatMap((section) => section.fields);
const productMasterImageField: ProductFormField = {
  key: "productImagePath",
  label: "商品画像",
  description: "JPEG、PNG、WebP、GIF形式の画像を登録できます。",
  input: "image",
};
const productMasterDisplayFields = [
  productMasterImageField,
  productMasterListFields.find((field) => field.key === "name"),
  productMasterListFields.find((field) => field.key === "jan"),
  ...productMasterListFields.filter(
    (field) =>
      field.key !== "name" &&
      field.key !== "jan" &&
      field.key !== "productImagePath" &&
      field.key !== "unitVolumeUnit",
  ),
].filter((field): field is ProductFormField => Boolean(field));

function createEmptyProductMasterExtraForm() {
  return Object.fromEntries(productMasterExtraFields.map((field) => [field.key, ""])) as Record<
    ProductMasterExtraKey,
    string
  >;
}

function normalizeProductMasterExtraForm(form: ProductForm) {
  return Object.fromEntries(
    productMasterExtraFields.map((field) => {
      const value = form[field.key].trim();

      if (!value) {
        return [field.key, null];
      }

      if (field.type === "number") {
        const numericValue = Number(value);
        return [field.key, Number.isFinite(numericValue) ? numericValue : null];
      }

      return [field.key, value];
    }),
  ) as Partial<Record<ProductMasterExtraKey, string | number | null>>;
}

function productMasterExtraToForm(product: Product) {
  return Object.fromEntries(
    productMasterExtraFields.map((field) => {
      const value = product[field.key];
      return [field.key, value === null || value === undefined ? "" : String(value)];
    }),
  ) as Record<ProductMasterExtraKey, string>;
}

const productMasterExcelKeyByHeader: Record<string, keyof ProductForm> = {
  正式商品名: "formalProductName",
  "商品名：漢字": "name",
  "商品名:漢字": "name",
  "商品名：カタカナ": "productNameKana",
  "商品名:カタカナ": "productNameKana",
  CSV出力用商品名: "csvExportProductName",
  製造メーカーコード: "manufacturerCode",
  製造メーカー名: "manufacturerName",
  JANコード: "jan",
  消費税率区分: "taxRate",
  仕切価格: "wholesalePrice",
  参考売価: "referenceRetailPrice",
  定価: "retailPrice",
  仕入れ入数: "purchaseLotQuantity",
  販売入数: "salesLotQuantity",
  最低発注単位: "minimumOrderUnit",
  ケースGTIN: "caseGtin",
  "バラ幅（mm）": "unitWidthMm",
  "バラ高さ（mm）": "unitHeightMm",
  "バラ奥行（mm）": "unitDepthMm",
  バラ容量: "unitVolumeL",
  "バラ容量（L）": "unitVolumeL",
  バラ容量単位: "unitVolumeUnit",
  "バラ重量（g）": "unitWeightG",
  "ケース幅（mm）": "caseWidthMm",
  "ケース高さ（mm）": "caseHeightMm",
  "ケース奥行（mm）": "caseDepthMm",
  "ケース容量（L）": "caseVolumeL",
  "ケース重量（g）": "caseWeightG",
  レシート表示商品名: "receiptProductName",
  商品特徴: "productFeatures",
  商品キャッチ: "productCatchcopy",
  使い方: "usageInstructions",
  使用上の注意: "usagePrecautions",
  全成分: "ingredients",
  原産国: "countryOfOrigin",
  "使用期限日数(消費期限日数)": "shelfLifeDays",
  危険物区分: "hazardousMaterialCategory",
};

const productMasterNumericKeys = new Set<keyof ProductForm>([
  "wholesalePrice",
  "retailPrice",
  "referenceRetailPrice",
  "purchaseLotQuantity",
  "salesLotQuantity",
  "unitWidthMm",
  "unitHeightMm",
  "unitDepthMm",
  "unitVolumeL",
  "unitWeightG",
  "caseWidthMm",
  "caseHeightMm",
  "caseDepthMm",
  "caseVolumeL",
  "caseWeightG",
]);
const productMasterDescriptionRowsAfterHeader = 1;

async function parseProductMasterExcel(
  file: File,
  clientId: string,
  currentProducts: Product[],
): Promise<ParsedProductMasterExcel> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];

  if (!sheet) {
    throw new Error("シートが見つかりません。");
  }

  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
    raw: true,
  });
  const headerRowIndex = rows.findIndex((row) =>
    row.some((cell) => normalizeProductMasterHeader(cell) === "JANコード"),
  );

  if (headerRowIndex === -1) {
    throw new Error("JANコードの列が見つかりません。商品マスタテンプレートを確認してください。");
  }

  const headerEntries = rows[headerRowIndex]
    .map((cell, index) => ({
      index,
      key: productMasterExcelKeyByHeader[normalizeProductMasterHeader(cell)],
    }))
    .filter((entry): entry is { index: number; key: keyof ProductForm } => Boolean(entry.key));
  const products: ParsedProductMasterExcel["products"] = [];
  const errors: string[] = [];
  const dataStartIndex = getProductMasterDataStartIndex(rows, headerRowIndex);

  rows.slice(dataStartIndex).forEach((row, rowOffset) => {
    if (isEmptyProductMasterExcelRow(row)) {
      return;
    }

    const rowNumber = dataStartIndex + rowOffset + 1;
    const values = Object.fromEntries(
      headerEntries
        .map(({ index, key }) => [key, normalizeProductMasterExcelCell(row[index], key)])
        .filter(([, value]) => value !== ""),
    ) as Partial<Record<keyof ProductForm, string>>;
    const productNameFromExcel = values.name || values.formalProductName || values.productNameKana || "";
    const existingProduct = findExistingProductForProductMasterExcelRow({
      clientId,
      currentProducts,
      jan: values.jan,
      productName: productNameFromExcel,
      formalProductName: values.formalProductName,
      productNameKana: values.productNameKana,
    });
    const jan = normalizeJanCell(values.jan) || existingProduct?.jan || "";

    if (!jan) {
      errors.push(`${rowNumber}行目: JANコードが空です。既存商品を更新する場合も、商品名で1件に特定できる必要があります。`);
      return;
    }

    const productName = values.name || values.formalProductName || existingProduct?.name || "";

    if (!productName) {
      errors.push(`${rowNumber}行目: 商品名が空です`);
      return;
    }

    const wholesalePrice = parseProductMasterNumber(values.wholesalePrice);

    if (wholesalePrice === null && existingProduct?.wholesalePrice === undefined) {
      errors.push(`${rowNumber}行目: 仕切価格が空、または数字ではありません`);
      return;
    }

    const nextProduct: Product = {
      jan,
      clientId,
      internalSku: existingProduct?.internalSku ?? "",
      cooolaCode: existingProduct?.cooolaCode ?? "",
      name: productName,
      wholesalePrice: wholesalePrice ?? existingProduct?.wholesalePrice ?? 0,
      taxRate: parseProductMasterTaxRate(values.taxRate) ?? existingProduct?.taxRate ?? 0.1,
      retailPrice: parseProductMasterNumber(values.retailPrice) ?? existingProduct?.retailPrice ?? null,
      payoutRate: existingProduct?.payoutRate ?? null,
      memo: existingProduct?.memo ?? "",
      ...productMasterExtraToForm(existingProduct ?? createEmptyProduct(jan, clientId, productName)),
    };

    for (const field of productMasterExtraFields) {
      const value = values[field.key];

      if (value === undefined) {
        continue;
      }

      nextProduct[field.key] =
        field.type === "number" ? parseProductMasterNumber(value) : value;
    }

    nextProduct.payoutRate = calculatePayoutRateFromPrices(
      nextProduct.wholesalePrice,
      nextProduct.retailPrice,
    );

    products.push({
      product: nextProduct,
      previousJan:
        existingProduct && existingProduct.jan !== jan ? existingProduct.jan : undefined,
    });
  });

  return { products, errors };
}

function createEmptyProduct(jan: string, clientId: string, name: string): Product {
  return {
    jan,
    clientId,
    internalSku: "",
    cooolaCode: "",
    name,
    wholesalePrice: 0,
    taxRate: 0.1,
    retailPrice: null,
    payoutRate: null,
    memo: "",
  };
}

function getProductMasterDataStartIndex(rows: unknown[][], headerRowIndex: number) {
  const firstPossibleDataIndex = headerRowIndex + productMasterDescriptionRowsAfterHeader + 1;
  const firstPossibleDataRow = rows[firstPossibleDataIndex] ?? [];
  const rowText = firstPossibleDataRow.map((cell) => String(cell ?? "")).join(" ");

  if (/（例）|\(例\)|例）|サンプル/i.test(rowText)) {
    return firstPossibleDataIndex + 1;
  }

  return firstPossibleDataIndex;
}

function findExistingProductForProductMasterExcelRow({
  clientId,
  currentProducts,
  jan,
  productName,
  formalProductName,
  productNameKana,
}: {
  clientId: string;
  currentProducts: Product[];
  jan?: string;
  productName?: string;
  formalProductName?: string;
  productNameKana?: string;
}) {
  const normalizedJan = normalizeJanCell(jan);
  const clientProducts = currentProducts.filter((product) => product.clientId === clientId);

  if (normalizedJan) {
    return clientProducts.find((product) => product.jan === normalizedJan);
  }

  const candidateNames = [productName, formalProductName, productNameKana]
    .map(normalizeProductMasterNameForMatching)
    .filter(Boolean);

  if (candidateNames.length === 0) {
    return undefined;
  }

  const matches = clientProducts.filter((product) => {
    const productNames = [
      product.name,
      product.formalProductName,
      product.productNameKana,
    ]
      .map(normalizeProductMasterNameForMatching)
      .filter(Boolean);

    return candidateNames.some((candidateName) => productNames.includes(candidateName));
  });

  return matches.length === 1 ? matches[0] : undefined;
}

function normalizeProductMasterNameForMatching(value: unknown) {
  return String(value ?? "")
    .replace(/\s/g, "")
    .trim()
    .toLowerCase();
}

function normalizeProductMasterHeader(value: unknown) {
  return String(value ?? "")
    .replace(/\s/g, "")
    .trim();
}

function normalizeProductMasterExcelCell(value: unknown, key: keyof ProductForm) {
  if (value === null || value === undefined) {
    return "";
  }

  if (key === "jan" || key === "caseGtin") {
    return normalizeJanCell(value);
  }

  const normalizedValue = String(value).trim();

  if (!normalizedValue) {
    return "";
  }

  if (productMasterNumericKeys.has(key)) {
    const numericValue = parseProductMasterNumber(normalizedValue);
    return numericValue === null ? "" : String(numericValue);
  }

  return normalizedValue;
}

function normalizeJanCell(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.round(value));
  }

  const normalizedValue = String(value ?? "")
    .trim()
    .replace(/\s/g, "")
    .replace(/\.0$/, "");

  if (/^\d+$/.test(normalizedValue)) {
    return normalizedValue;
  }

  return normalizedValue;
}

function isEmptyProductMasterExcelRow(row: unknown[]) {
  return row.every((cell) => String(cell ?? "").trim() === "");
}

function parseProductMasterNumber(value: string | undefined) {
  if (!value) {
    return null;
  }

  const numericText = value.replace(/[,\s円]/g, "");
  const numericValue = Number(numericText);
  return Number.isFinite(numericValue) ? numericValue : null;
}

function parseProductMasterTaxRate(value: string | undefined) {
  if (!value) {
    return null;
  }

  const numericText = value.replace("%", "").trim();
  const numericValue = Number(numericText);

  if (!Number.isFinite(numericValue)) {
    return null;
  }

  return numericValue > 1 ? numericValue / 100 : numericValue;
}

export function OrderWorkbench({
  initialData,
  view = "orders",
  initialClientId,
  initialStoreChain,
  initialStoreIntroductionClientId,
  initialSelloutClientId,
  basePath = "",
  isDemoMode = false,
}: {
  initialData: OrderWorkbenchInitialData;
  view?: WorkbenchView;
  initialClientId?: string;
  initialStoreChain?: string;
  initialStoreIntroductionClientId?: string;
  initialSelloutClientId?: string;
  basePath?: string;
  isDemoMode?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [currentMonth] = useState(() => jstCurrentMonth());
  const initialSelection = getInitialSelection(initialData, currentMonth, initialClientId);
  // allClients は契約が終了したクライアントも含む（名前の表示用）。clients は画面の選択肢に出すものだけ。
  const [allClients, setClients] = useState<Client[]>(initialData.clients);
  const [showEndedClients, setShowEndedClients] = useState(false);
  const clients = useMemo(
    () => (showEndedClients ? allClients : filterActiveClients(allClients, currentMonth)),
    [allClients, currentMonth, showEndedClients],
  );
  const endedClientIds = useMemo(
    () => allClients.filter((client) => isClientEnded(client, currentMonth)).map((client) => client.id),
    [allClients, currentMonth],
  );
  const hiddenClientIdsKey = showEndedClients ? "" : endedClientIds.join(",");
  const [suppliers, setSuppliers] = useState<Supplier[]>(initialData.suppliers);
  const [selectedClientId, setSelectedClientId] = useState(initialSelection.clientId);
  const [selectedSupplierId, setSelectedSupplierId] = useState(initialSelection.supplierId);
  const [products, setProducts] = useState<Product[]>(initialData.products);
  const [productTotalCount, setProductTotalCount] = useState(initialData.productTotalCount);
  const [orders, setOrders] = useState<Order[]>(dedupeOrdersByKey(initialData.orders));
  const [importBatches, setImportBatches] = useState<ImportBatch[]>(initialData.importBatches);
  const [deletionLogs, setDeletionLogs] = useState<DeletionLog[]>(initialData.deletionLogs);
  const [deliveryDestinations, setDeliveryDestinations] = useState<DeliveryDestination[]>(
    initialData.deliveryDestinations,
  );
  const [stores, setStores] = useState<Store[]>(initialData.stores);
  const [storeLocations, setStoreLocations] = useState<StoreLocationRecord[]>(
    initialData.storeLocations ?? [],
  );
  const [selectedStoreChain, setSelectedStoreChain] = useState(initialStoreChain ?? "");
  const [storeChainFilter, setStoreChainFilter] = useState("");
  const [storeLocationSearch, setStoreLocationSearch] = useState("");
  const [isSyncingStoreLocations, setIsSyncingStoreLocations] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [productForm, setProductForm] = useState<ProductForm>(emptyProductForm);
  const [deliveryDestinationForm, setDeliveryDestinationForm] =
    useState<DeliveryDestinationForm>(emptyDeliveryDestinationForm);
  const [storeForm, setStoreForm] = useState<StoreForm>(emptyStoreForm);
  const [productNotice, setProductNotice] = useState("");
  const [deliveryDestinationNotice, setDeliveryDestinationNotice] = useState("");
  const [storeNotice, setStoreNotice] = useState("");
  const [storeLocationSyncNotice, setStoreLocationSyncNotice] = useState("");
  const [officialStoreSyncPrompt, setOfficialStoreSyncPrompt] = useState<null | {
    chainName: OfficialStoreChainName;
    newStoreCount: number;
    officialCount: number;
    currentCount: number;
    sampleStoreNames: string[];
  }>(null);
  const [clientName, setClientName] = useState("");
  const [clientNotice, setClientNotice] = useState("");
  const [orderSearch, setOrderSearch] = useState("");
  const [orderFileSearch, setOrderFileSearch] = useState("");
  const [orderStatusFilter, setOrderStatusFilter] = useState("all");
  const [orderPeriodFilter, setOrderPeriodFilter] = useState<OrderPeriodFilter>("all");
  const [orderPeriodStart, setOrderPeriodStart] = useState("");
  const [orderPeriodEnd, setOrderPeriodEnd] = useState("");
  const [payoutMonth, setPayoutMonth] = useState(getCurrentMonthValue());
  const [sellInPeriodStart, setSellInPeriodStart] = useState(getCurrentMonthStartValue());
  const [sellInPeriodEnd, setSellInPeriodEnd] = useState(getCurrentMonthEndValue());
  const [sellInStoreFilter, setSellInStoreFilter] = useState("all");
  const [sellInSearch, setSellInSearch] = useState("");
  const [productSearch, setProductSearch] = useState("");
  const [productClientFilter, setProductClientFilter] = useState("all");
  const [isProductExportPanelOpen, setIsProductExportPanelOpen] = useState(false);
  const [productExportClientFilter, setProductExportClientFilter] = useState("all");
  const [productExportSearch, setProductExportSearch] = useState("");
  const [selectedProductExportKeys, setSelectedProductExportKeys] = useState<string[]>([]);
  const [productRegistrationClientId, setProductRegistrationClientId] =
    useState(initialSelection.clientId);
  const [deliveryWholesalerFilter, setDeliveryWholesalerFilter] = useState("all");
  const [customWholesalerOptions, setCustomWholesalerOptions] = useState<string[]>([]);
  const [productPage, setProductPage] = useState(0);
  const [deliveryDestinationPage, setDeliveryDestinationPage] = useState(0);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [productMasterFileInputKey, setProductMasterFileInputKey] = useState(0);
  const [deliveryDestinationFileInputKey, setDeliveryDestinationFileInputKey] = useState(0);
  const [csvExportedOrderIds, setCsvExportedOrderIds] = useState<string[]>([]);
  const [isProcessingFile, setIsProcessingFile] = useState(false);
  const [isSavingImport, setIsSavingImport] = useState(false);
  const [savingOrderId, setSavingOrderId] = useState<string | null>(null);
  const [isSavingProduct, setIsSavingProduct] = useState(false);
  const [isLoadingProductPage, setIsLoadingProductPage] = useState(false);
  const [isImportingProductMaster, setIsImportingProductMaster] = useState(false);
  const [isSavingDeliveryDestination, setIsSavingDeliveryDestination] = useState(false);
  const [isSavingStore, setIsSavingStore] = useState(false);
  const [isSavingClient, setIsSavingClient] = useState(false);
  const [isEditingClientMaster, setIsEditingClientMaster] = useState(false);
  const [clientMasterDrafts, setClientMasterDrafts] = useState<ClientMasterDraft[]>([]);
  const [isEditingProductMaster, setIsEditingProductMaster] = useState(false);
  const [productMasterDrafts, setProductMasterDrafts] = useState<ProductMasterDraft[]>([]);
  const [isEditingDeliveryDestinationMaster, setIsEditingDeliveryDestinationMaster] =
    useState(false);
  const [deliveryDestinationMasterDrafts, setDeliveryDestinationMasterDrafts] = useState<
    DeliveryDestinationMasterDraft[]
  >([]);
  const [isEditingStoreMaster, setIsEditingStoreMaster] = useState(false);
  const [storeMasterDrafts, setStoreMasterDrafts] = useState<StoreMasterDraft[]>([]);
  const skippedInitialProductPageLoadRef = useRef(false);
  const autoSyncedHandsRef = useRef(false);
  const [notice, setNoticeState] = useState("");
  const setNotice = (...messages: string[]) => {
    setNoticeState(messages.filter(Boolean).join(" "));
  };

  const selectableSuppliers = suppliers.filter(
    (supplier) => supplier.clientId === selectedClientId,
  );
  const selectedSupplier =
    selectableSuppliers.find((supplier) => supplier.id === selectedSupplierId) ??
    selectableSuppliers[0];
  const selectedClient = clients.find((client) => client.id === selectedClientId);
  const selectedOrders = useMemo(
    () => orders.filter((order) => order.clientId === selectedClientId),
    [orders, selectedClientId],
  );
  const selectedProducts = useMemo(
    () => products.filter((product) => product.clientId === selectedClientId),
    [products, selectedClientId],
  );
  const usedProductKeys = useMemo(
    () =>
      new Set(
        orders.flatMap((order) =>
          order.lines.map((line) => buildProductKey(order.clientId, line.jan)),
        ),
      ),
    [orders],
  );
  const selectedDeliveryDestinations = useMemo(
    () => mergeDeliveryDestinations(deliveryDestinations),
    [deliveryDestinations],
  );
  const selectedImportBatches = useMemo(
    () => importBatches.filter((batch) => batch.clientId === selectedClientId),
    [importBatches, selectedClientId],
  );
  const pageTitle = getWorkbenchPageTitle(view);
  const missingJans = pendingImport?.missingJans ?? [];
  const filteredOrders = useMemo(
    () =>
      selectedOrders
        .filter((order) => {
        const normalizedSearch = orderSearch.trim().toLowerCase();
        const matchesSearch =
          !normalizedSearch ||
          [order.orderNo, order.sourceFile, order.shipToName, order.warehouse]
            .join(" ")
            .toLowerCase()
            .includes(normalizedSearch);
        const matchesStatus =
          orderStatusFilter === "all" || order.status === orderStatusFilter;
        const matchesPeriod = isOrderInPeriod(
          order,
          orderPeriodFilter,
          orderPeriodStart,
          orderPeriodEnd,
        );

        return matchesSearch && matchesStatus && matchesPeriod;
      })
        .sort(compareOrdersForWorkbench),
    [orderPeriodEnd, orderPeriodFilter, orderPeriodStart, orderSearch, orderStatusFilter, selectedOrders],
  );
  const savedImportBatches = useMemo(
    () => filterImportBatchesForOrderFiles(selectedImportBatches),
    [selectedImportBatches],
  );
  const dedupedImportBatches = useMemo(
    () => dedupeImportBatchesForDisplay(savedImportBatches, selectedOrders),
    [savedImportBatches, selectedOrders],
  );
  const filteredOrderFiles = useMemo(() => {
    const normalizedSearch = orderFileSearch.trim().toLowerCase();

    return dedupedImportBatches.filter((batch) => {
      if (!normalizedSearch) {
        return true;
      }

      const relatedOrders = getOrdersForImportBatch(batch, selectedOrders);
      return [batch.fileName, batch.status, ...relatedOrders.map((order) => order.orderNo)]
        .join(" ")
        .toLowerCase()
        .includes(normalizedSearch);
    });
  }, [dedupedImportBatches, orderFileSearch, selectedOrders]);

  const totalAmount = useMemo(
    () =>
      selectedOrders.reduce(
        (sum, order) =>
          sum +
          order.lines.reduce(
            (lineSum, line) => lineSum + calculateLineAmount(order, line, products),
            0,
          ),
        0,
      ),
    [products, selectedOrders],
  );
  const payoutLines = useMemo(
    () => buildPayoutLineRows(selectedOrders, products, payoutMonth),
    [payoutMonth, products, selectedOrders],
  );
  const payoutSummary = useMemo(() => summarizePayoutLines(payoutLines), [payoutLines]);
  const payoutWholesaleTotal = payoutSummary.wholesaleTotal;
  const payoutFbpFeeTotal = payoutSummary.fbpFeeTotal;
  const payoutTotal = payoutSummary.payoutTotal;
  const payoutQtyTotal = payoutSummary.qtyTotal;
  const payoutIssueCount = payoutSummary.issueCount;
  const sellInRows = useMemo(
    () =>
      buildSellInRows({
        orders: selectedOrders,
        products: selectedProducts,
        stores,
        startDate: sellInPeriodStart,
        endDate: sellInPeriodEnd,
        storeFilter: sellInStoreFilter,
        search: sellInSearch,
      }),
    [selectedOrders, selectedProducts, sellInPeriodEnd, sellInPeriodStart, sellInSearch, sellInStoreFilter, stores],
  );
  const sellInStores = useMemo(
    () =>
      buildSellInStoreOptions({
        orders: selectedOrders,
        products: selectedProducts,
        stores,
        startDate: sellInPeriodStart,
        endDate: sellInPeriodEnd,
        search: sellInSearch,
      }),
    [selectedOrders, selectedProducts, sellInPeriodEnd, sellInPeriodStart, sellInSearch, stores],
  );
  const sellInOrderCount = useMemo(
    () =>
      countSellInOrders({
        orders: selectedOrders,
        products: selectedProducts,
        stores,
        startDate: sellInPeriodStart,
        endDate: sellInPeriodEnd,
        storeFilter: sellInStoreFilter,
        search: sellInSearch,
      }),
    [selectedOrders, selectedProducts, sellInPeriodEnd, sellInPeriodStart, sellInSearch, sellInStoreFilter, stores],
  );
  const sellInTotals = useMemo(
    () => ({
      qty: sellInRows.reduce((total, row) => total + row.qty, 0),
      wholesaleAmount: sumNullableAmounts(sellInRows.map((row) => row.wholesaleAmount)),
      retailAmount: sumNullableAmounts(sellInRows.map((row) => row.retailAmount)),
      issueCount: sellInRows.filter((row) => row.hasIssue).length,
    }),
    [sellInRows],
  );
  const sellInPaceContext = useMemo(
    () => buildSellInPaceContext(sellInPeriodStart, sellInPeriodEnd),
    [sellInPeriodEnd, sellInPeriodStart],
  );
  const sellInPreviousRows = useMemo(
    () =>
      sellInPaceContext
        ? buildSellInRows({
            orders: selectedOrders,
            products: selectedProducts,
            stores,
            startDate: sellInPaceContext.previousStartDate,
            endDate: sellInPaceContext.previousEndDate,
            storeFilter: sellInStoreFilter,
            search: sellInSearch,
          })
        : [],
    [selectedOrders, selectedProducts, sellInPaceContext, sellInSearch, sellInStoreFilter, stores],
  );
  const sellInPreviousOrderCount = useMemo(
    () =>
      sellInPaceContext
        ? countSellInOrders({
            orders: selectedOrders,
            products: selectedProducts,
            stores,
            startDate: sellInPaceContext.previousStartDate,
            endDate: sellInPaceContext.previousEndDate,
            storeFilter: sellInStoreFilter,
            search: sellInSearch,
          })
        : 0,
    [selectedOrders, selectedProducts, sellInPaceContext, sellInSearch, sellInStoreFilter, stores],
  );
  const sellInPaceDiffs = useMemo(() => {
    if (!sellInPaceContext) {
      return null;
    }

    if (sellInPreviousRows.length === 0) {
      return { orderCount: null, qty: null, wholesaleAmount: null, retailAmount: null };
    }

    const { elapsedDays, previousMonthDays } = sellInPaceContext;
    const toPaceDiff = (current: number | null, previousTotal: number | null) => {
      if (current === null || previousTotal === null) {
        return null;
      }

      return Math.round(current - (previousTotal / previousMonthDays) * elapsedDays);
    };

    return {
      orderCount: toPaceDiff(sellInOrderCount, sellInPreviousOrderCount),
      qty: toPaceDiff(
        sellInTotals.qty,
        sellInPreviousRows.reduce((total, row) => total + row.qty, 0),
      ),
      wholesaleAmount: toPaceDiff(
        sellInTotals.wholesaleAmount,
        sumNullableAmounts(sellInPreviousRows.map((row) => row.wholesaleAmount)),
      ),
      retailAmount: toPaceDiff(
        sellInTotals.retailAmount,
        sumNullableAmounts(sellInPreviousRows.map((row) => row.retailAmount)),
      ),
    };
  }, [sellInOrderCount, sellInPaceContext, sellInPreviousOrderCount, sellInPreviousRows, sellInTotals]);
  const sellInDailyChartRows = useMemo(
    () => buildSellInDailyChartRows(sellInRows),
    [sellInRows],
  );
  const sellInProductChartRows = useMemo(
    () => buildSellInProductChartRows(sellInRows),
    [sellInRows],
  );
  const shippedOrderCount = useMemo(
    () => selectedOrders.filter((order) => order.status === "shipped").length,
    [selectedOrders],
  );
  const checkedHistoryOrders = useMemo(
    () =>
      selectedOrders.filter(
        (order) => order.status === "confirmed" || order.status === "shipped",
      ),
    [selectedOrders],
  );
  const sentHistoryOrders = useMemo(
    () => selectedOrders.filter((order) => order.status === "shipped"),
    [selectedOrders],
  );
  const selectedDeletionLogs = useMemo(
    () => deletionLogs.filter((log) => log.clientId === selectedClientId),
    [deletionLogs, selectedClientId],
  );
  const filteredProducts = useMemo(() => {
    if (view === "products") {
      return products;
    }

    const keyword = productSearch.trim().toLowerCase();

    return products.filter((product) => {
      const matchesClient =
        productClientFilter === "all" || product.clientId === productClientFilter;
      const matchesKeyword =
        !keyword ||
        [
          product.jan,
          product.name,
          product.cooolaCode,
          getClientName(product.clientId, allClients),
        ]
          .join(" ")
          .toLowerCase()
          .includes(keyword);

      return matchesClient && matchesKeyword;
    });
  }, [allClients, productClientFilter, productSearch, products, view]);
  const exportCandidateProducts = useMemo(() => {
    const keyword = productExportSearch.trim().toLowerCase();

    return products.filter((product) => {
      const matchesClient =
        productExportClientFilter === "all" || product.clientId === productExportClientFilter;
      const matchesKeyword =
        !keyword ||
        [
          product.jan,
          product.name,
          product.formalProductName,
          product.productNameKana,
          getClientName(product.clientId, allClients),
        ]
          .join(" ")
          .toLowerCase()
          .includes(keyword);

      return matchesClient && matchesKeyword;
    });
  }, [allClients, productExportClientFilter, productExportSearch, products]);
  const selectedProductExportKeySet = useMemo(
    () => new Set(selectedProductExportKeys),
    [selectedProductExportKeys],
  );
  const selectedProductExportProducts = useMemo(
    () =>
      products.filter((product) =>
        selectedProductExportKeySet.has(buildProductKey(product.clientId, product.jan)),
      ),
    [products, selectedProductExportKeySet],
  );
  const pagedProducts = useMemo(
    () =>
      view === "products" ? filteredProducts : paginateItems(filteredProducts, productPage).items,
    [filteredProducts, productPage, view],
  );
  const normalizedProductPage =
    view === "products" ? productPage : paginateItems(filteredProducts, productPage).page;
  const productPaginationTotalItems =
    view === "products" ? productTotalCount : filteredProducts.length;
  const selectedWholesalerOptions = useMemo(
    () =>
      Array.from(
        new Set(
          [
            ...customWholesalerOptions,
            ...selectedDeliveryDestinations.map(getDeliveryWholesalerName),
          ]
            .map((name) => name.trim())
            .filter(Boolean),
        ),
      ),
    [customWholesalerOptions, selectedDeliveryDestinations],
  );
  const filteredDeliveryDestinations = useMemo(() => {
    if (deliveryWholesalerFilter === "all") {
      return selectedDeliveryDestinations;
    }

    return selectedDeliveryDestinations.filter(
      (destination) => getDeliveryWholesalerName(destination) === deliveryWholesalerFilter,
    );
  }, [deliveryWholesalerFilter, selectedDeliveryDestinations]);
  const storeLocationsByChain = useMemo(
    () => groupStoreLocationsByChain(storeLocations),
    [storeLocations],
  );
  const filteredStoreChains = useMemo(() => {
    const query = storeChainFilter.trim().toLowerCase();
    const filtered = !query
      ? stores
      : stores.filter(
          (store) =>
            store.name.toLowerCase().includes(query) ||
            store.aliases.some((alias) => alias.toLowerCase().includes(query)),
        );

    return [...filtered].sort((left, right) => left.name.localeCompare(right.name, "ja"));
  }, [storeChainFilter, stores]);
  const syncedStoreChains = useMemo(
    () =>
      [...stores]
        .filter((store) => (storeLocationsByChain.get(store.name)?.length ?? 0) > 0)
        .sort((left, right) => left.name.localeCompare(right.name, "ja")),
    [storeLocationsByChain, stores],
  );
  const hasSyncedStoreChains = syncedStoreChains.length > 0;
  const selectedChainStoreLocations = useMemo(() => {
    if (!selectedStoreChain) {
      return [];
    }

    return filterStoreLocations(
      storeLocationsByChain.get(selectedStoreChain) ?? [],
      storeLocationSearch,
    );
  }, [selectedStoreChain, storeLocationSearch, storeLocationsByChain]);
  const pagedDeliveryDestinations = useMemo(
    () =>
      paginateItems(filteredDeliveryDestinations, deliveryDestinationPage).items,
    [deliveryDestinationPage, filteredDeliveryDestinations],
  );
  const normalizedDeliveryDestinationPage = paginateItems(
    filteredDeliveryDestinations,
    deliveryDestinationPage,
  ).page;

  useEffect(() => {
    const persistedClientId = readSelectedClientId();
    const showEnded = readShowEndedClients();

    if (showEnded) {
      setShowEndedClients(true);
    }

    const resolvedClientId = resolveSelectedClientId(showEnded ? allClients : clients, {
      urlClientId: initialClientId,
      persistedClientId,
    });

    if (!resolvedClientId) {
      return;
    }

    if (!persistedClientId) {
      writeSelectedClientId(resolvedClientId);
    }

    const firstSupplier = suppliers.find((supplier) => supplier.clientId === resolvedClientId);
    setSelectedClientId(resolvedClientId);
    setSelectedSupplierId(firstSupplier?.id ?? "");
    setProductRegistrationClientId(resolvedClientId);

    if (resolvedClientId !== initialClientId) {
      const params = new URLSearchParams(window.location.search);
      params.set("clientId", resolvedClientId);
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    }
    // Restore persisted client once per page mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (view !== "stores" || selectedStoreChain) {
      return;
    }

    const preferredChain =
      (initialStoreChain &&
      stores.some((store) => store.name === initialStoreChain) &&
      (storeLocationsByChain.get(initialStoreChain)?.length ?? 0) > 0
        ? initialStoreChain
        : undefined) ??
      syncedStoreChains[0]?.name ??
      "";

    if (preferredChain) {
      setSelectedStoreChain(preferredChain);
    }
  }, [initialStoreChain, selectedStoreChain, storeLocationsByChain, stores, syncedStoreChains, view]);

  useEffect(() => {
    if (view !== "stores" || selectedStoreChain !== "ハンズ") {
      return;
    }

    const handsCount = storeLocationsByChain.get("ハンズ")?.length ?? 0;
    if (handsCount > 0 || autoSyncedHandsRef.current || isSyncingStoreLocations) {
      return;
    }

    autoSyncedHandsRef.current = true;
    void handleOfficialStoreSync("ハンズ", { isAuto: true });
  }, [isSyncingStoreLocations, selectedStoreChain, storeLocationsByChain, view]);

  useEffect(() => {
    if (view !== "products") {
      return;
    }

    if (!skippedInitialProductPageLoadRef.current) {
      skippedInitialProductPageLoadRef.current = true;

      // 最初の一覧はサーバーが用意している。終了したクライアントを隠すときだけ、読み直す。
      if (!hiddenClientIdsKey) {
        return;
      }
    }

    let isActive = true;
    const timeoutId = window.setTimeout(async () => {
      setIsLoadingProductPage(true);
      try {
        const result = await fetchProductMasterProducts({
          clientId: productClientFilter,
          search: productSearch,
          page: productPage,
          pageSize: masterPageSize,
          excludeClientIds: hiddenClientIdsKey ? hiddenClientIdsKey.split(",") : [],
        });

        if (!isActive) {
          return;
        }

        if (!result.ok) {
          setProductNotice(result.message);
          return;
        }

        setProducts(result.products);
        setProductTotalCount(result.totalCount);
      } catch (error) {
        if (isActive) {
          setProductNotice(`商品マスタの読み込みに失敗しました: ${getErrorMessage(error)}`);
        }
      } finally {
        if (isActive) {
          setIsLoadingProductPage(false);
        }
      }
    }, 250);

    return () => {
      isActive = false;
      window.clearTimeout(timeoutId);
    };
  }, [hiddenClientIdsKey, productClientFilter, productPage, productSearch, view]);

  function handleFileChange(file: File | null) {
    if (!file) {
      return;
    }

    if (!isPdfFile(file)) {
      setNotice("発注ファイルはPDFのみアップロードできます。");
      setFileInputKey((current) => current + 1);
      return;
    }

    setIsProcessingFile(true);
    setNotice(`${file.name} を読み取っています...`);
    readFileForImport(file)
      .then(async (result) => {
        setNotice(`${file.name} を保存しています...`);
        const uploadedFile = await uploadPdfForViewing(file);

        if (result.type === "pdf") {
          await handlePdfImport(file.name, result, uploadedFile);
          return;
        }

        throw new Error("発注ファイルはPDFのみアップロードできます。");
      })
      .catch((error: unknown) => {
        const message = getErrorMessage(error);
        showImportErrorPopup([{ row: 0, field: "file", message }], "ファイルを読めませんでした。");
        setNotice(message);
      })
      .finally(() => {
        setIsProcessingFile(false);
        setFileInputKey((current) => current + 1);
      });
  }

  async function uploadPdfForViewing(file: File) {
    if (!isPdfFile(file) || !selectedClientId || !selectedSupplier) {
      return undefined;
    }

    if (file.size > 4 * 1024 * 1024) {
      setNotice("PDFが大きいためファイル保存をスキップします。取込は続行します。");
      return undefined;
    }

    try {
      const formData = new FormData();
      formData.append("clientId", selectedClientId);
      formData.append("supplierId", selectedSupplier.id);
      formData.append("file", file);

      const uploadResult = await uploadOrderFile(formData);
      if (!uploadResult.ok || !uploadResult.path) {
        setNotice(uploadResult.ok ? "PDFファイルの保存をスキップしました。取込は続行します。" : `${uploadResult.message} 取込は続行します。`);
        return undefined;
      }

      return {
        path: uploadResult.path,
        url: uploadResult.url,
      };
    } catch {
      setNotice("PDFファイルの保存に失敗しました。取込は続行します。");
      return undefined;
    }
  }

  async function handlePdfImport(
    fileName: string,
    result: Extract<FileReadResult, { type: "pdf" }>,
    uploadedFile?: UploadedOrderFile,
  ) {
    setPendingImport(null);

    if (!selectedClientId || !selectedSupplier) {
      const message = "選択中クライアントの取込設定が見つかりません。";
      showImportErrorPopup([{ row: 0, field: "client", message }]);
      setNotice(message);
      return;
    }

    const parseResult = parsePdfOrderText({
      text: result.text,
      mapping: getSupplierMapping(selectedSupplier.mappingKey),
      deliveryDestinations: selectedDeliveryDestinations,
    });

    if (parseResult.errors.length > 0) {
      setIsSavingImport(true);
      const saveResult = await saveBlockedImport({
        clientId: selectedClientId,
        supplierId: selectedSupplier.id,
        fileName,
        fileStoragePath: uploadedFile?.path,
        errors: parseResult.errors,
      });
      setIsSavingImport(false);
      if (saveResult.ok) {
        setImportBatches((current) => [
          buildImportBatch(
            fileName,
            "blocked",
            parseResult.errors,
            uploadedFile?.path,
            uploadedFile?.url,
            saveResult.operatorName,
          ),
          ...current,
        ]);
      }
      const message = saveResult.ok
        ? `PDFは読み取れましたが、受注に変換できない項目があります。${saveResult.message}`
        : saveResult.message;
      showImportErrorPopup(parseResult.errors, message);
      setNotice(message);
      return;
    }

    await applyImport(parseResult.rows, fileName, uploadedFile);
  }

  async function applyImport(
    rows: Record<string, unknown>[],
    fileName: string,
    uploadedFile?: UploadedOrderFile,
  ) {
    if (!selectedClientId || !selectedSupplier) {
      const message = "選択中クライアントの取込設定が見つかりません。";
      showImportErrorPopup([{ row: 0, field: "client", message }]);
      setNotice(message);
      return;
    }

    const mapping = getSupplierMapping(selectedSupplier.mappingKey);
    const draft = buildImportDraft({
      rows,
      clientId: selectedClientId,
      supplier: selectedSupplier,
      mapping,
      products,
      clients,
      existingOrders: orders,
      sourceFile: fileName,
    });

    if (draft.errors.length > 0) {
      setPendingImport({
        rows,
        fileName,
        fileStoragePath: uploadedFile?.path,
        fileStorageUrl: uploadedFile?.url,
        missingJans: draft.missingJans,
      });
      setIsSavingImport(true);
      const saveResult = await saveBlockedImport({
        clientId: selectedClientId,
        supplierId: selectedSupplier.id,
        fileName,
        fileStoragePath: uploadedFile?.path,
        errors: draft.errors,
      });
      setIsSavingImport(false);
      if (saveResult.ok) {
        setImportBatches((current) => [
          buildImportBatch(
            fileName,
            "blocked",
            draft.errors,
            uploadedFile?.path,
            uploadedFile?.url,
            saveResult.operatorName,
          ),
          ...current,
        ]);
      }
      const message = saveResult.ok
        ? `怪しい点があるため受注は保存していません。${saveResult.message}`
        : saveResult.message;
      showImportErrorPopup(draft.errors, message, {
        selectedClientName: getClientName(selectedClientId, allClients),
      });
      setNotice(message);
      return;
    }

    setIsSavingImport(true);
    const ordersToSave = applyStoreNamesToOrders(draft.orders, stores);
    const saveResult = await saveImportedOrders({
      clientId: selectedClientId,
      supplierId: selectedSupplier.id,
      fileName,
      fileStoragePath: uploadedFile?.path,
      orders: ordersToSave,
    });
    setIsSavingImport(false);

    if (!saveResult.ok) {
      showImportErrorPopup([{ row: 0, field: "save", message: saveResult.message }]);
      setNotice(saveResult.message);
      return;
    }

    if (saveResult.attachedFileOnly) {
      const attachedOrderIds = new Set(Object.values(saveResult.orderIds ?? {}));
      setOrders((current) =>
        current.map((order) =>
          attachedOrderIds.has(order.id)
            ? {
                ...order,
                sourceFile: fileName,
                sourceFilePath: uploadedFile?.path,
                sourceFileUrl: uploadedFile?.url,
              }
            : order,
        ),
      );
      setPendingImport(null);
      setImportBatches((current) => [
        buildImportBatch(fileName, "saved", [], uploadedFile?.path, uploadedFile?.url, saveResult.operatorName),
        ...current,
      ]);
      setNotice(saveResult.message);
      return;
    }

    const savedOrders = applySavedOrderIds(ordersToSave, saveResult.orderIds).map((order) => ({
      ...order,
      sourceFilePath: uploadedFile?.path,
      sourceFileUrl: uploadedFile?.url,
    }));
    setOrders((current) => mergeImportedOrders(current, savedOrders));
    await promptToRegisterUnknownStores(savedOrders);
    setPendingImport(null);
    setImportBatches((current) => [
      buildImportBatch(fileName, "saved", [], uploadedFile?.path, uploadedFile?.url, saveResult.operatorName),
      ...current,
    ]);
    setNotice(`${ordersToSave.length}件の受注を imported として保存しました。${saveResult.message}`);
  }

  async function promptToRegisterUnknownStores(importedOrders: Order[]) {
    const candidates = extractUnknownStoreCandidates(importedOrders, stores);

    if (candidates.length === 0) {
      return;
    }

    let currentStores = stores;
    const savedStores: Store[] = [];

    for (const candidate of candidates) {
      const targetName = window.prompt(
        [
          `発注書の備考欄から「${candidate}」を検出しました。`,
          "店舗マスタに登録する場合は店舗名を入力してください。",
          "既存店舗名を入力すると、その店舗の別名として追加します。",
          "登録しない場合はキャンセルしてください。",
        ].join("\n"),
        candidate,
      );

      if (targetName === null) {
        continue;
      }

      const normalizedTargetName = targetName.trim();

      if (!normalizedTargetName) {
        continue;
      }

      const existingStore = currentStores.find(
        (store) => normalizeStoreMatchText(store.name) === normalizeStoreMatchText(normalizedTargetName),
      );
      const nextStore: Store = existingStore
        ? {
            ...existingStore,
            aliases: Array.from(new Set([...existingStore.aliases, candidate, normalizedTargetName])),
          }
        : {
            id: createId(),
            name: normalizedTargetName,
            aliases: normalizedTargetName === candidate ? [] : [candidate],
          };

      const saveResult = await saveStore(nextStore);

      if (!saveResult.ok) {
        setStoreNotice(saveResult.message);
        setNotice(saveResult.message);
        return;
      }

      currentStores = [
        ...currentStores.filter((store) => store.id !== saveResult.store.id),
        saveResult.store,
      ];
      savedStores.push(saveResult.store);
    }

    if (savedStores.length > 0) {
      setStores(currentStores);
      setStoreNotice(`${savedStores.length}件の店舗候補を店舗マスタに反映しました。`);
      setNotice(`${savedStores.length}件の店舗候補を店舗マスタに反映しました。`);
    }
  }

  async function registerProduct(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setProductNotice("");

    const normalizedForm = {
      jan: productForm.jan.trim(),
      internalSku: productForm.internalSku.trim(),
      cooolaCode: productForm.cooolaCode.trim(),
      name: productForm.name.trim(),
      wholesalePrice: productForm.wholesalePrice.trim(),
      taxRate: productForm.taxRate.trim(),
      retailPrice: productForm.retailPrice.trim(),
      memo: productForm.memo.trim(),
    };
    const wholesalePrice = Number(normalizedForm.wholesalePrice);
    const taxRate = Number(normalizedForm.taxRate);
    const retailPrice = Number(normalizedForm.retailPrice);
    const payoutRate = calculatePayoutRateFromPrices(wholesalePrice, retailPrice);
    const normalizedExtraFields = normalizeProductMasterExtraForm(productForm);

    if (
      !normalizedForm.jan ||
      !normalizedForm.name ||
      !normalizedForm.wholesalePrice ||
      !normalizedForm.retailPrice
    ) {
      setNotice("JAN、商品名、仕切価格、定価は必須です。COOOLa商品コードは任意です。");
      setProductNotice("JAN、商品名、仕切価格、定価は必須です。COOOLa商品コードは任意です。");
      return;
    }

    if (!Number.isFinite(wholesalePrice) || wholesalePrice < 0) {
      setNotice("下代（税抜）は0以上の数字で入力してください。");
      setProductNotice("下代（税抜）は0以上の数字で入力してください。");
      return;
    }

    if (!Number.isFinite(taxRate) || taxRate < 0) {
      setNotice("税率は0以上の数字で入力してください。");
      setProductNotice("税率は0以上の数字で入力してください。");
      return;
    }

    if (!Number.isFinite(retailPrice) || retailPrice < 0) {
      setNotice("上代（税抜）は0以上の数字で入力してください。");
      setProductNotice("上代（税抜）は0以上の数字で入力してください。");
      return;
    }

    const registrationClient = clients.find((client) => client.id === productRegistrationClientId);
    const registrationClientFbpFeeRate = registrationClient?.fbpFeeRate ?? 0.08;

    if (!productRegistrationClientId || !registrationClient) {
      setNotice("登録先クライアントを選択してください。");
      setProductNotice("登録先クライアントを選択してください。");
      return;
    }

    if (!isValidPayoutRate(payoutRate, registrationClientFbpFeeRate)) {
      const message = `仕切価格と定価から算出した掛け率が、FBP手数料率（${formatNullableRate(registrationClientFbpFeeRate)}）以下です。価格を確認してください。`;
      setNotice(message);
      setProductNotice(message);
      return;
    }

    const nextProduct: Product = {
      jan: normalizedForm.jan,
      clientId: productRegistrationClientId,
      internalSku: normalizedForm.internalSku,
      cooolaCode: normalizedForm.cooolaCode,
      name: normalizedForm.name,
      wholesalePrice,
      taxRate,
      retailPrice,
      payoutRate,
      memo: normalizedForm.memo,
      productImagePath: productForm.productImagePath || undefined,
      productImageUrl: productForm.productImageUrl || undefined,
      ...normalizedExtraFields,
    };

    setIsSavingProduct(true);

    const saveResult = await saveProduct(nextProduct);
    setIsSavingProduct(false);

    if (!saveResult.ok) {
      setNotice(saveResult.message);
      setProductNotice(saveResult.message);
      return;
    }

    const nextProducts = [
      ...products.filter(
        (product) => !(product.clientId === productRegistrationClientId && product.jan === nextProduct.jan),
      ),
      nextProduct,
    ];

    setProducts(nextProducts);
    setProductForm(emptyProductForm);
    setNotice(`${nextProduct.jan} を商品マスタに登録しました。${saveResult.message}`);
    setProductNotice(`${nextProduct.jan} を商品マスタに登録しました。`);

    if (pendingImport) {
      const nextMissingJans = pendingImport.missingJans.filter((jan) => jan !== nextProduct.jan);
      setPendingImport({ ...pendingImport, missingJans: nextMissingJans });

      if (nextMissingJans.length === 0) {
        await retryImportAfterProductRegistration(
          pendingImport.rows,
          pendingImport.fileName,
          nextProducts,
          pendingImport.fileStoragePath,
          pendingImport.fileStorageUrl,
        );
      }
    }
  }

  async function handleProductMasterExcelChange(file: File | null) {
    if (!file) {
      return;
    }

    if (!productRegistrationClientId) {
      setProductNotice("登録先クライアントを選択してください。");
      setProductMasterFileInputKey((current) => current + 1);
      return;
    }

    setIsImportingProductMaster(true);
    setIsSavingProduct(true);
    setProductNotice(`${file.name} を読み込んでいます。`);

    try {
      const existingProductsResult = await fetchProductsForProductMasterImport(productRegistrationClientId);
      const existingProducts = existingProductsResult.ok ? existingProductsResult.products : products;
      const parsed = await parseProductMasterExcel(file, productRegistrationClientId, existingProducts);

      if (parsed.products.length === 0) {
        setProductNotice(
          parsed.errors.length > 0
            ? `登録できる商品がありませんでした。${parsed.errors.slice(0, 3).join(" / ")}`
            : "登録できる商品がありませんでした。",
        );
        return;
      }

      const savedProducts: Product[] = [];
      const saveMessages = new Set<string>();

      for (const { product, previousJan } of parsed.products) {
        const saveResult = await saveProduct(product, { previousJan });

        if (!saveResult.ok) {
          setProductNotice(saveResult.message);
          setNotice(saveResult.message);
          return;
        }

        savedProducts.push(product);
        saveMessages.add(saveResult.message);
      }

      setProducts((current) => {
        const importedKeys = new Set(
          savedProducts.map((product) => buildProductKey(product.clientId, product.jan)),
        );
        const replacedKeys = new Set(
          parsed.products.flatMap(({ product, previousJan }) =>
            previousJan ? [buildProductKey(product.clientId, previousJan)] : [],
          ),
        );

        return [
          ...current.filter(
            (product) =>
              !importedKeys.has(buildProductKey(product.clientId, product.jan)) &&
              !replacedKeys.has(buildProductKey(product.clientId, product.jan)),
          ),
          ...savedProducts,
        ];
      });

      const errorText =
        parsed.errors.length > 0
          ? ` ${parsed.errors.length}行は未登録です: ${parsed.errors.slice(0, 3).join(" / ")}`
          : "";
      const extraMessage = Array.from(saveMessages).find((message) =>
        message.includes("追加項目を保存するには"),
      );
      const migrationText = extraMessage ? ` ${extraMessage}` : "";
      setProductNotice(`${savedProducts.length}件の商品マスタをExcelから登録しました。${errorText}${migrationText}`);
      setNotice(`${savedProducts.length}件の商品マスタをExcelから登録しました。`);
    } catch (error) {
      const message = getErrorMessage(error);
      setProductNotice(`商品マスタExcelを読み込めませんでした: ${message}`);
      setNotice(`商品マスタExcelを読み込めませんでした: ${message}`);
    } finally {
      setIsImportingProductMaster(false);
      setIsSavingProduct(false);
      setProductMasterFileInputKey((current) => current + 1);
    }
  }

  async function registerDeliveryDestination(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setDeliveryDestinationNotice("");

    const normalizedForm = {
      code: deliveryDestinationForm.code.trim(),
      wholesalerName: deliveryDestinationForm.wholesalerName.trim(),
      name: deliveryDestinationForm.name.trim(),
      postalCode: deliveryDestinationForm.postalCode.trim(),
      address1: deliveryDestinationForm.address1.trim(),
      address2: deliveryDestinationForm.address2.trim(),
      address3: deliveryDestinationForm.address3.trim(),
      tel: deliveryDestinationForm.tel.trim(),
      aliases: deliveryDestinationForm.aliases
        .split(/[\n,、]/)
        .map((alias) => alias.trim())
        .filter(Boolean),
    };

    if (!selectedClientId) {
      setNotice("先にクライアントを選んでください。");
      setDeliveryDestinationNotice("先にクライアントを選んでください。");
      return;
    }

    if (
      !normalizedForm.code ||
      !normalizedForm.wholesalerName ||
      !normalizedForm.name ||
      !normalizedForm.postalCode ||
      !normalizedForm.address1 ||
      !normalizedForm.tel
    ) {
      const message = "配送先コード、問屋名、配送先名、郵便番号、住所1、TELは必須です。";
      setNotice(message);
      setDeliveryDestinationNotice(message);
      return;
    }

    const nextDestination: DeliveryDestination = {
      code: normalizedForm.code,
      wholesalerName: normalizedForm.wholesalerName,
      name: normalizedForm.name,
      postalCode: normalizedForm.postalCode,
      address1: normalizedForm.address1,
      address2: normalizedForm.address2,
      address3: normalizedForm.address3,
      tel: normalizedForm.tel,
      aliases: [normalizedForm.name, ...normalizedForm.aliases],
    };

    setIsSavingDeliveryDestination(true);
    const saveResult = await saveDeliveryDestination(nextDestination);
    setIsSavingDeliveryDestination(false);

    if (!saveResult.ok) {
      setNotice(saveResult.message);
      setDeliveryDestinationNotice(saveResult.message);
      return;
    }

    setDeliveryDestinations((current) => [
      ...current.filter(
        (destination) =>
          getDeliveryDestinationStorageKey(destination) !==
          getDeliveryDestinationStorageKey(nextDestination),
      ),
      nextDestination,
    ]);
    setDeliveryDestinationForm(emptyDeliveryDestinationForm);
    setNotice(`${nextDestination.code} を配送先マスタに登録しました。${saveResult.message}`);
    setDeliveryDestinationNotice(`${nextDestination.code} を配送先マスタに登録しました。`);
  }

  async function registerStore(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const store: Store = {
      id: createId(),
      name: storeForm.name.trim(),
      aliases: parseAliasText(storeForm.aliases),
    };

    if (!store.name) {
      setStoreNotice("店舗名を入力してください。");
      return;
    }

    setIsSavingStore(true);
    const saveResult = await saveStore(store);
    setIsSavingStore(false);

    if (!saveResult.ok) {
      setStoreNotice(saveResult.message);
      setNotice(saveResult.message);
      return;
    }

    setStores((current) => [
      ...current.filter((currentStore) => currentStore.id !== saveResult.store.id),
      saveResult.store,
    ]);
    setStoreForm(emptyStoreForm);
    setStoreNotice(`${saveResult.store.name} を店舗マスタに登録しました。`);
    setNotice(`${saveResult.store.name} を店舗マスタに登録しました。${saveResult.message}`);
  }

  function startStoreMasterEdit() {
    setStoreMasterDrafts(stores.map(createStoreMasterDraft));
    setStoreNotice("");
    setIsEditingStoreMaster(true);
  }

  function cancelStoreMasterEdit() {
    setStoreMasterDrafts([]);
    setIsEditingStoreMaster(false);
    setStoreNotice("店舗マスタの編集をキャンセルしました。");
  }

  function updateStoreMasterDraft(index: number, patch: Partial<StoreMasterDraft>) {
    setStoreMasterDrafts((current) =>
      current.map((draft, draftIndex) =>
        draftIndex === index ? { ...draft, ...patch } : draft,
      ),
    );
  }

  async function saveStoreMasterDrafts() {
    const nextStores: Store[] = [];

    for (const draft of storeMasterDrafts) {
      const store: Store = {
        id: draft.id,
        name: draft.name.trim(),
        aliases: parseAliasText(draft.aliases),
      };
      const currentStore = stores.find((current) => current.id === draft.id);

      if (!store.name) {
        setStoreNotice("店舗名を入力してください。");
        return;
      }

      if (!currentStore || hasStoreChanged(currentStore, store)) {
        nextStores.push(store);
      }
    }

    if (nextStores.length === 0) {
      setStoreNotice("変更はありません。");
      setIsEditingStoreMaster(false);
      return;
    }

    setIsSavingStore(true);

    for (const store of nextStores) {
      const saveResult = await saveStore(store);

      if (!saveResult.ok) {
        setIsSavingStore(false);
        setStoreNotice(saveResult.message);
        setNotice(saveResult.message);
        return;
      }
    }

    setIsSavingStore(false);
    setStores((current) =>
      current.map((store) => nextStores.find((nextStore) => nextStore.id === store.id) ?? store),
    );
    setStoreMasterDrafts([]);
    setIsEditingStoreMaster(false);
    setStoreNotice(`${nextStores.length}件の店舗マスタを更新しました。`);
    setNotice(`${nextStores.length}件の店舗マスタを更新しました。`);
  }

  async function importDeliveryDestinationsFromFile(file: File | null) {
    if (!file) {
      return;
    }

    setDeliveryDestinationNotice("");
    setIsSavingDeliveryDestination(true);

    try {
      const { destinations, errors } = await parseDeliveryDestinationSpreadsheet(file);

      if (destinations.length === 0) {
        if (errors.length > 0) {
          showImportErrorPopup(errors, "配送先一覧を登録できませんでした。");
          setDeliveryDestinationNotice("配送先一覧の内容に不足があります。");
          return;
        }

        const message = "登録できる配送先がありませんでした。";
        showImportErrorPopup([{ row: 0, field: "file", message }], message);
        setDeliveryDestinationNotice(message);
        return;
      }

      for (const destination of destinations) {
        const saveResult = await saveDeliveryDestination(destination);

        if (!saveResult.ok) {
          setDeliveryDestinationNotice(saveResult.message);
          setNotice(saveResult.message);
          return;
        }
      }

      const importedWholesalerNames = destinations
        .map((destination) => getDeliveryWholesalerName(destination))
        .filter(Boolean);
      setCustomWholesalerOptions((current) =>
        Array.from(new Set([...current, ...importedWholesalerNames])),
      );
      setDeliveryDestinations((current) => [
        ...current.filter(
          (destination) =>
            !destinations.some(
              (nextDestination) =>
                getDeliveryDestinationStorageKey(destination) ===
                getDeliveryDestinationStorageKey(nextDestination),
            ),
        ),
        ...destinations,
      ]);
      setDeliveryDestinationPage(0);
      const skippedRows = errors.map((error) => `${error.row}行目`).join("、");
      const noticeMessage =
        errors.length > 0
          ? `${destinations.length}件の配送先マスタを登録しました。${errors.length}件は情報不足のためスキップしました（${skippedRows}）。`
          : `${destinations.length}件の配送先マスタを一括登録しました。`;
      setDeliveryDestinationNotice(noticeMessage);
    } catch (error) {
      const message = getErrorMessage(error);
      showImportErrorPopup([{ row: 0, field: "file", message }], "配送先一覧を読み込めませんでした。");
      setDeliveryDestinationNotice(message);
    } finally {
      setIsSavingDeliveryDestination(false);
      setDeliveryDestinationFileInputKey((current) => current + 1);
    }
  }

  function startProductMasterEdit() {
    setProductMasterDrafts(pagedProducts.map(createProductMasterDraft));
    setProductNotice("");
    setIsEditingProductMaster(true);
  }

  function cancelProductMasterEdit() {
    setProductMasterDrafts([]);
    setIsEditingProductMaster(false);
    setProductNotice("商品マスタの編集をキャンセルしました。");
  }

  function updateProductMasterDraft(index: number, patch: Partial<ProductMasterDraft>) {
    setProductMasterDrafts((current) =>
      current.map((draft, draftIndex) =>
        draftIndex === index ? { ...draft, ...patch } : draft,
      ),
    );
  }

  async function uploadProductImageFile(clientId: string, jan: string, file: File) {
    const formData = new FormData();
    formData.set("clientId", clientId);
    if (jan.trim()) {
      formData.set("jan", jan.trim());
    }
    formData.set("file", file);
    return uploadProductImage(formData);
  }

  async function persistListedProductImage(product: Product, path: string, url: string) {
    const nextProduct: Product = {
      ...product,
      productImagePath: path || undefined,
      productImageUrl: url || undefined,
    };
    const saveResult = await saveProduct(nextProduct);

    if (!saveResult.ok) {
      setProductNotice(saveResult.message);
      return;
    }

    setProducts((current) =>
      current.map((item) =>
        item.clientId === product.clientId && item.jan === product.jan ? nextProduct : item,
      ),
    );
    setProductNotice(path ? "商品画像を保存しました。" : "商品画像を削除しました。");
  }

  async function handleListedProductImageUpload(product: Product, file: File | null) {
    if (!file) {
      return;
    }

    const uploadResult = await uploadProductImageFile(product.clientId, product.jan, file);

    if (!uploadResult.ok) {
      setProductNotice(uploadResult.message);
      return;
    }

    await persistListedProductImage(product, uploadResult.path, uploadResult.url ?? "");
  }

  async function handleListedProductImageClear(product: Product) {
    await persistListedProductImage(product, "", "");
  }

  async function saveProductMasterDrafts() {
    const productUpdates: Array<{ product: Product; previousJan?: string }> = [];

    for (const draft of productMasterDrafts) {
      const normalizedProduct = normalizeProductDraft(draft, draft.originalClientId);
      const janChanged = normalizedProduct.product.jan !== draft.originalJan;
      const draftClient = allClients.find((client) => client.id === draft.originalClientId);
      const draftClientFbpFeeRate = draftClient?.fbpFeeRate ?? 0.08;

      if (
        !normalizedProduct.product.jan ||
        !normalizedProduct.product.name ||
        !draft.wholesalePrice.trim()
      ) {
        setProductNotice("JAN、商品名、下代（税抜）は必須です。");
        return;
      }

      if (
        janChanged &&
        products.some(
          (product) =>
            product.clientId === draft.originalClientId &&
            product.jan === normalizedProduct.product.jan &&
            product.jan !== draft.originalJan,
        )
      ) {
        setProductNotice(`JANコード ${normalizedProduct.product.jan} は同じクライアントですでに登録されています。`);
        return;
      }

      if (
        !Number.isFinite(normalizedProduct.product.wholesalePrice) ||
        normalizedProduct.product.wholesalePrice < 0
      ) {
        setProductNotice(`${normalizedProduct.product.jan} の下代（税抜）は0以上の数字で入力してください。`);
        return;
      }

      if (
        !Number.isFinite(normalizedProduct.product.taxRate) ||
        normalizedProduct.product.taxRate < 0
      ) {
        setProductNotice(`${normalizedProduct.product.jan} の税率は0以上の数字で入力してください。`);
        return;
      }

      if (
        draft.retailPrice.trim() &&
        (
          normalizedProduct.product.retailPrice === null ||
          !Number.isFinite(normalizedProduct.product.retailPrice) ||
          normalizedProduct.product.retailPrice < 0
        )
      ) {
        setProductNotice(`${normalizedProduct.product.jan} の上代（税抜）は0以上の数字で入力してください。`);
        return;
      }

      if (
        draft.retailPrice.trim() &&
        !isValidPayoutRate(
          calculatePayoutRateFromPrices(
            normalizedProduct.product.wholesalePrice,
            normalizedProduct.product.retailPrice,
          ),
          draftClientFbpFeeRate,
        )
      ) {
        setProductNotice(
          `${getClientName(draft.originalClientId, allClients)} / ${normalizedProduct.product.jan} の仕切価格と定価から算出した掛け率が、FBP手数料率（${formatNullableRate(draftClientFbpFeeRate)}）以下です。`,
        );
        return;
      }

      const currentProduct = products.find(
        (product) => product.clientId === draft.originalClientId && product.jan === draft.originalJan,
      );

      if (!currentProduct || hasProductChanged(currentProduct, normalizedProduct.product) || janChanged) {
        productUpdates.push({
          product: normalizedProduct.product,
          previousJan: janChanged ? draft.originalJan : undefined,
        });
      }
    }

    if (productUpdates.length === 0) {
      setProductNotice("変更はありません。");
      setIsEditingProductMaster(false);
      return;
    }

    setIsSavingProduct(true);

    for (const { product, previousJan } of productUpdates) {
      const saveResult = await saveProduct(product, { previousJan });

      if (!saveResult.ok) {
        setIsSavingProduct(false);
        setProductNotice(saveResult.message);
        setNotice(saveResult.message);
        return;
      }
    }

    setIsSavingProduct(false);
    setProducts((current) => {
      let nextProducts = [...current];

      for (const { product, previousJan } of productUpdates) {
        if (previousJan) {
          nextProducts = nextProducts.filter(
            (item) => !(item.clientId === product.clientId && item.jan === previousJan),
          );
        }

        const existingIndex = nextProducts.findIndex(
          (item) => item.clientId === product.clientId && item.jan === product.jan,
        );

        if (existingIndex >= 0) {
          nextProducts[existingIndex] = product;
        } else {
          nextProducts.push(product);
        }
      }

      return nextProducts;
    });
    setOrders((current) =>
      current.map((order) => ({
        ...order,
        lines: order.lines.map((line) => {
          const update = productUpdates.find(
            ({ product, previousJan }) =>
              previousJan &&
              order.clientId === product.clientId &&
              line.jan === previousJan,
          );

          if (!update?.previousJan) {
            return line;
          }

          return { ...line, jan: update.product.jan };
        }),
      })),
    );
    setProductMasterDrafts([]);
    setIsEditingProductMaster(false);
    setProductNotice(`${productUpdates.length}件の商品マスタを更新しました。`);
    setNotice(`${productUpdates.length}件の商品マスタを更新しました。`);
  }

  async function removeProductFromMaster(clientId: string, jan: string) {
    if (usedProductKeys.has(buildProductKey(clientId, jan))) {
      setProductNotice("この商品は受注明細で使用されているため削除できません。商品名や下代（税抜）の編集はできます。");
      return;
    }

    const confirmed = window.confirm(`${getClientName(clientId, allClients)} / JAN ${jan} を商品マスタから削除します。よろしいですか？`);

    if (!confirmed) {
      return;
    }

    setIsSavingProduct(true);
    const saveResult = await deleteProduct({ clientId, jan });
    setIsSavingProduct(false);

    if (!saveResult.ok) {
      setProductNotice(saveResult.message);
      return;
    }

    setProducts((current) =>
      current.filter((product) => !(product.clientId === clientId && product.jan === jan)),
    );
    setProductMasterDrafts((current) =>
      current.filter((draft) => !(draft.originalClientId === clientId && draft.originalJan === jan)),
    );
    setProductNotice(`${jan} を商品マスタから削除しました。`);
  }

  function startDeliveryDestinationMasterEdit() {
    setDeliveryDestinationMasterDrafts(
      pagedDeliveryDestinations.map(createDeliveryDestinationMasterDraft),
    );
    setDeliveryDestinationNotice("");
    setIsEditingDeliveryDestinationMaster(true);
  }

  function cancelDeliveryDestinationMasterEdit() {
    setDeliveryDestinationMasterDrafts([]);
    setIsEditingDeliveryDestinationMaster(false);
    setDeliveryDestinationNotice("配送先マスタの編集をキャンセルしました。");
  }

  function updateDeliveryDestinationMasterDraft(
    index: number,
    patch: Partial<DeliveryDestinationMasterDraft>,
  ) {
    setDeliveryDestinationMasterDrafts((current) =>
      current.map((draft, draftIndex) =>
        draftIndex === index ? { ...draft, ...patch } : draft,
      ),
    );
  }

  async function saveDeliveryDestinationMasterDrafts() {
    const nextDestinations: DeliveryDestination[] = [];

    for (const draft of deliveryDestinationMasterDrafts) {
      const nextDestination = normalizeDeliveryDestinationDraft(draft);

      if (
        !nextDestination.code ||
        !nextDestination.wholesalerName ||
        !nextDestination.name ||
        !nextDestination.postalCode ||
        !nextDestination.address1 ||
        !nextDestination.tel
      ) {
        setDeliveryDestinationNotice("配送先コード、問屋名、配送先名、郵便番号、住所1、TELは必須です。");
        return;
      }

      const currentDestination = selectedDeliveryDestinations.find(
        (destination) =>
          destination.code === draft.originalCode &&
          getDeliveryWholesalerName(destination) === draft.originalWholesalerName,
      );

      if (!currentDestination || hasDeliveryDestinationChanged(currentDestination, nextDestination)) {
        nextDestinations.push(nextDestination);
      }
    }

    if (nextDestinations.length === 0) {
      setDeliveryDestinationNotice("変更はありません。");
      setIsEditingDeliveryDestinationMaster(false);
      return;
    }

    setIsSavingDeliveryDestination(true);

    for (const destination of nextDestinations) {
      const saveResult = await saveDeliveryDestination(destination);

      if (!saveResult.ok) {
        setIsSavingDeliveryDestination(false);
        setDeliveryDestinationNotice(saveResult.message);
        setNotice(saveResult.message);
        return;
      }
    }

    setIsSavingDeliveryDestination(false);
    setDeliveryDestinations((current) => [
      ...current.filter(
        (destination) =>
          !nextDestinations.some(
            (nextDestination) =>
              getDeliveryDestinationStorageKey(destination) ===
              getDeliveryDestinationStorageKey(nextDestination),
          ),
      ),
      ...nextDestinations,
    ]);
    setDeliveryDestinationMasterDrafts([]);
    setIsEditingDeliveryDestinationMaster(false);
    setDeliveryDestinationNotice(`${nextDestinations.length}件の配送先マスタを更新しました。`);
    setNotice(`${nextDestinations.length}件の配送先マスタを更新しました。`);
  }

  async function retryImportAfterProductRegistration(
    rows: Record<string, unknown>[],
    fileName: string,
    nextProducts: Product[],
    fileStoragePath?: string,
    fileStorageUrl?: string,
  ) {
    if (!selectedSupplier) {
      return;
    }

    const draft = buildImportDraft({
      rows,
      clientId: selectedClientId,
      supplier: selectedSupplier,
      mapping: getSupplierMapping(selectedSupplier.mappingKey),
      products: nextProducts,
      clients,
      existingOrders: orders,
      sourceFile: fileName,
    });

    if (draft.errors.length > 0) {
      const message = "商品登録後もエラーが残っています。";
      showImportErrorPopup(draft.errors, message, {
        selectedClientName: getClientName(selectedClientId, allClients),
      });
      setNotice(message);
      return;
    }

    setIsSavingImport(true);
    const ordersToSave = applyStoreNamesToOrders(draft.orders, stores);
    const saveResult = await saveImportedOrders({
      clientId: selectedClientId,
      supplierId: selectedSupplier.id,
      fileName,
      fileStoragePath,
      orders: ordersToSave,
    });
    setIsSavingImport(false);

    if (!saveResult.ok) {
      showImportErrorPopup([{ row: 0, field: "save", message: saveResult.message }]);
      setNotice(saveResult.message);
      return;
    }

    if (saveResult.attachedFileOnly) {
      const attachedOrderIds = new Set(Object.values(saveResult.orderIds ?? {}));
      setOrders((current) =>
        current.map((order) =>
          attachedOrderIds.has(order.id)
            ? {
                ...order,
                sourceFile: fileName,
                sourceFilePath: fileStoragePath,
                sourceFileUrl: fileStorageUrl,
              }
            : order,
        ),
      );
      setPendingImport(null);
      setImportBatches((current) => [
        buildImportBatch(fileName, "saved", [], fileStoragePath, fileStorageUrl, saveResult.operatorName),
        ...current,
      ]);
      setNotice(saveResult.message);
      return;
    }

    const savedOrders = applySavedOrderIds(ordersToSave, saveResult.orderIds).map((order) => ({
      ...order,
      sourceFilePath: fileStoragePath,
      sourceFileUrl: fileStorageUrl,
    }));
    setOrders((current) => mergeImportedOrders(current, savedOrders));
    setPendingImport(null);
    setImportBatches((current) => [
      buildImportBatch(fileName, "saved", [], fileStoragePath, fileStorageUrl, saveResult.operatorName),
      ...current,
    ]);
    setNotice(`商品登録後に再チェックし、受注を自動保存しました。${saveResult.message}`);
  }

  async function updateOrderStatus(orderId: string, action: "confirm" | "undo" | "ship") {
    const targetOrder = orders.find((order) => order.id === orderId);
    if (!targetOrder) {
      setNotice("対象の受注が見つかりません。");
      return;
    }

    if (action === "confirm") {
      const confirmed = window.confirm(
        [
          `発注番号 ${targetOrder.orderNo} をチェック済みにします。`,
          "",
          "チェック済みにすると、この時点の商品価格・税率を受注に固定します。",
          "後から商品マスターの価格や税率を変更しても、この受注金額は変わりません。",
          "",
          "よろしいですか？",
        ].join("\n"),
      );

      if (!confirmed) {
        return;
      }
    }

    if (action === "ship") {
      const confirmed = window.confirm(
        targetOrder.status === "shipped"
          ? `発注番号 ${targetOrder.orderNo} の発送済みを解除します。よろしいですか？`
          : `発注番号 ${targetOrder.orderNo} を発送済みにします。よろしいですか？`,
      );

      if (!confirmed) {
        return;
      }
    }

    setSavingOrderId(orderId);
    const saveResult = await saveOrderStatusAction(targetOrder, action);
    setSavingOrderId(null);

    if (!saveResult.ok) {
      setNotice(saveResult.message);
      return;
    }

    setOrders((current) =>
      current.map((order) => {
        if (order.id !== orderId) {
          return order;
        }

        if (action === "confirm") {
          return {
            ...confirmOrderWithPayoutFee(order, products, selectedClient?.fbpFeeRate ?? 0.08),
            checkedByName: saveResult.checkedByName ?? order.checkedByName,
          };
        }

        if (action === "ship") {
          const isUndoShip = order.status === "shipped";
          return {
            ...order,
            status: isUndoShip ? "confirmed" : "shipped",
            shippedByName: isUndoShip ? undefined : saveResult.shippedByName ?? order.shippedByName,
          };
        }

        return {
          ...order,
          status: "imported",
          checkedByName: undefined,
          lines: order.lines.map((line) => ({
            ...line,
            unitPriceSnapshot: null,
            taxRateSnapshot: null,
            amount: null,
            retailPriceSnapshot: null,
            payoutRateSnapshot: null,
            fbpFeeRateSnapshot: null,
            payoutAmount: null,
          })),
        };
      }),
    );
    setNotice(saveResult.message);
  }

  async function updateOrderArrivalDueDate(orderId: string, arrivalDueDate: string) {
    const targetOrder = orders.find((order) => order.id === orderId);

    if (!targetOrder) {
      setNotice("対象の受注が見つかりません。");
      return;
    }

    if (!arrivalDueDate || Number.isNaN(Date.parse(arrivalDueDate))) {
      setNotice("到着指定日を日付で入力してください。");
      return;
    }

    setSavingOrderId(orderId);
    const saveResult = await updateOrderArrivalDueDateInSupabase({
      clientId: targetOrder.clientId,
      orderId: targetOrder.id,
      arrivalDueDate,
    });
    setSavingOrderId(null);

    if (!saveResult.ok) {
      setNotice(saveResult.message);
      return;
    }

    setOrders((current) =>
      current.map((order) =>
        order.id === orderId
          ? {
              ...order,
              arrivalDueDate,
              deliveryDueDate: arrivalDueDate,
            }
          : order,
      ),
    );
    setNotice(saveResult.message);
  }

  async function updateOrderStoreName(orderId: string, storeName: string) {
    const targetOrder = orders.find((order) => order.id === orderId);

    if (!targetOrder) {
      setNotice("対象の受注が見つかりません。");
      return false;
    }

    setSavingOrderId(orderId);
    const saveResult = await updateOrderStoreNameInSupabase({
      clientId: targetOrder.clientId,
      orderId: targetOrder.id,
      storeName,
    });
    setSavingOrderId(null);

    if (!saveResult.ok) {
      setNotice(saveResult.message);
      return false;
    }

    setOrders((current) =>
      current.map((order) =>
        order.id === orderId
          ? {
              ...order,
              storeName,
            }
          : order,
      ),
    );
    setNotice(saveResult.message);
    return true;
  }

  async function saveOrderStatusAction(
    targetOrder: Order,
    action: "confirm" | "undo" | "ship",
  ) {
    if (action === "confirm") {
      return confirmOrderInSupabase({
        clientId: targetOrder.clientId,
        orderId: targetOrder.id,
      });
    }

    if (action === "ship") {
      if (targetOrder.status === "shipped") {
        return markOrderCheckedInSupabase({
          clientId: targetOrder.clientId,
          orderId: targetOrder.id,
        });
      }

      return markOrderShippedInSupabase({
        clientId: targetOrder.clientId,
        orderId: targetOrder.id,
      });
    }

    return undoOrderConfirmationInSupabase({
      clientId: targetOrder.clientId,
      orderId: targetOrder.id,
    });
  }

  async function deleteOrder(orderId: string) {
    const targetOrder = orders.find((order) => order.id === orderId);
    if (!targetOrder) {
      setNotice("対象の受注が見つかりません。");
      return;
    }

    const confirmed = window.confirm(
      `発注番号 ${targetOrder.orderNo} を受注一覧とDBから削除します。よろしいですか？`,
    );

    if (!confirmed) {
      return;
    }

    setSavingOrderId(orderId);
    const saveResult = await deleteOrderInSupabase({
      clientId: targetOrder.clientId,
      orderId: targetOrder.id,
      supplierId: targetOrder.supplierId,
      orderNo: targetOrder.orderNo,
    });
    setSavingOrderId(null);

    if (!saveResult.ok) {
      setNotice(saveResult.message);
      return;
    }

    const orderKey = buildOrderMergeKey(targetOrder);
    setOrders((current) => current.filter((order) => buildOrderMergeKey(order) !== orderKey));
    if (saveResult.deletionLog) {
      setDeletionLogs((current) => [saveResult.deletionLog!, ...current]);
    }
    setNotice(saveResult.message);
  }

  function exportCooolaCsv(orderId: string) {
    const targetOrder = orders.find((order) => order.id === orderId);

    if (!targetOrder) {
      setNotice("対象の受注が見つかりません。");
      return;
    }

    if (targetOrder.status !== "confirmed" && targetOrder.status !== "shipped") {
      setNotice("メーカー向けCSVはチェック済みまたは発送済み受注だけ出力できます。");
      return;
    }

    downloadTextFile({
      fileName: buildCooolaExportFileName(targetOrder),
      text: buildCooolaCsv(targetOrder, products, selectedDeliveryDestinations),
      type: "text/csv;charset=utf-8",
    });
    setCsvExportedOrderIds((current) =>
      current.includes(orderId) ? current : [...current, orderId],
    );
    setNotice(`発注番号 ${targetOrder.orderNo} のメーカー向けCSVを出力しました。`);
  }

  function exportSellInCsv() {
    downloadTextFile({
      fileName: buildSellInExportFileName("csv", sellInPeriodStart, sellInPeriodEnd),
      text: Papa.unparse(buildSellInExportRows(sellInRows)),
      type: "text/csv;charset=utf-8",
    });
    setNotice("セルインデータCSVを出力しました。");
  }

  function exportSellInExcel() {
    const worksheet = XLSX.utils.json_to_sheet(buildSellInExportRows(sellInRows));
    const workbook = XLSX.utils.book_new();

    XLSX.utils.book_append_sheet(workbook, worksheet, "セルイン");
    XLSX.writeFile(workbook, buildSellInExportFileName("xlsx", sellInPeriodStart, sellInPeriodEnd));
    setNotice("セルインデータExcelを出力しました。");
  }

  function openProductMasterExportPanel() {
    setProductExportClientFilter(productClientFilter);
    setProductExportSearch(productSearch);
    setSelectedProductExportKeys(filteredProducts.map((product) => buildProductKey(product.clientId, product.jan)));
    setIsProductExportPanelOpen(true);
  }

  function toggleProductExportSelection(product: Product, checked: boolean) {
    const productKey = buildProductKey(product.clientId, product.jan);

    setSelectedProductExportKeys((current) =>
      checked
        ? Array.from(new Set([...current, productKey]))
        : current.filter((key) => key !== productKey),
    );
  }

  function selectAllProductExportCandidates() {
    const candidateKeys = exportCandidateProducts.map((product) => buildProductKey(product.clientId, product.jan));
    setSelectedProductExportKeys((current) => Array.from(new Set([...current, ...candidateKeys])));
  }

  function clearProductExportSelection() {
    setSelectedProductExportKeys([]);
  }

  function exportProductMasterExcel() {
    if (selectedProductExportProducts.length === 0) {
      setProductNotice("Excel出力する商品を選択してください。");
      return;
    }

    const worksheet = XLSXStyle.utils.aoa_to_sheet(buildProductMasterExportRows(selectedProductExportProducts));
    const workbook = XLSXStyle.utils.book_new();

    worksheet["!cols"] = productMasterListFields.map((field) => ({
      wch: field.input === "textarea" ? 36 : Math.max(14, field.label.length * 2),
    }));
    styleProductMasterWorksheet(worksheet);
    XLSXStyle.utils.book_append_sheet(workbook, worksheet, "商品マスタ");
    XLSXStyle.writeFile(
      workbook,
      buildProductMasterExportFileName({
        clientName:
          productExportClientFilter === "all" ? "すべて" : getClientName(productExportClientFilter, allClients),
        search: productExportSearch,
      }),
    );
    setProductNotice(`${selectedProductExportProducts.length}件の商品マスタExcelを出力しました。`);
    setIsProductExportPanelOpen(false);
  }

  function handleStoreChainSelect(chainName: string) {
    setSelectedStoreChain(chainName);
    setStoreLocationSearch("");

    const params = new URLSearchParams(window.location.search);
    if (chainName) {
      params.set("chain", chainName);
    } else {
      params.delete("chain");
    }

    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  async function finalizeOfficialStoreSync(chainName: OfficialStoreChainName) {
    const response = await fetch("/api/official-store-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chain: chainName }),
      cache: "no-store",
    });
    const result = (await response.json()) as {
      ok: boolean;
      message: string;
      count: number;
    };

    setStoreLocationSyncNotice(result.message);

    if (result.ok) {
      const locations = await readStoreLocationRecords();
      setStoreLocations(locations);
      handleStoreChainSelect(chainName);
      router.refresh();
    } else {
      autoSyncedHandsRef.current = false;
    }
  }

  async function handleOfficialStoreSync(
    chainName: OfficialStoreChainName,
    options?: { isAuto?: boolean },
  ) {
    setIsSyncingStoreLocations(true);
    setStoreLocationSyncNotice(
      options?.isAuto ? `${chainName}公式サイトから店舗情報を取得しています...` : "",
    );

    try {
      const currentCount = storeLocationsByChain.get(chainName)?.length ?? 0;

      if (!options?.isAuto || currentCount > 0) {
        const previewResponse = await fetch(
          `/api/official-store-sync?chain=${encodeURIComponent(chainName)}`,
          { cache: "no-store" },
        );
        const preview = (await previewResponse.json()) as {
          ok: boolean;
          message?: string;
          newStoreCount: number;
          officialCount: number;
          currentCount: number;
          sampleStoreNames: string[];
        };

        if (!preview.ok) {
          setStoreLocationSyncNotice(preview.message ?? "公式サイトの確認に失敗しました。");
          autoSyncedHandsRef.current = false;
          return;
        }

        if (preview.newStoreCount > 0) {
          setOfficialStoreSyncPrompt({
            chainName,
            newStoreCount: preview.newStoreCount,
            officialCount: preview.officialCount,
            currentCount: preview.currentCount,
            sampleStoreNames: preview.sampleStoreNames ?? [],
          });
          return;
        }
      }

      await finalizeOfficialStoreSync(chainName);
    } catch (error) {
      autoSyncedHandsRef.current = false;
      setStoreLocationSyncNotice(
        error instanceof Error ? error.message : `${chainName}店舗住所の更新に失敗しました。`,
      );
    } finally {
      setIsSyncingStoreLocations(false);
    }
  }

  async function confirmOfficialStoreSync() {
    if (!officialStoreSyncPrompt) {
      return;
    }

    setIsSyncingStoreLocations(true);

    try {
      await finalizeOfficialStoreSync(officialStoreSyncPrompt.chainName);
      setOfficialStoreSyncPrompt(null);
    } catch (error) {
      setStoreLocationSyncNotice(
        error instanceof Error ? error.message : "店舗マスタの更新に失敗しました。",
      );
    } finally {
      setIsSyncingStoreLocations(false);
    }
  }

  function handleClientChange(clientId: string) {
    writeSelectedClientId(clientId);

    const params = new URLSearchParams(window.location.search);
    params.set("clientId", clientId);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });

    const firstSupplier = suppliers.find((supplier) => supplier.clientId === clientId);
    setSelectedClientId(clientId);
    setSelectedSupplierId(firstSupplier?.id ?? "");
    setProductRegistrationClientId(clientId);
    setPendingImport(null);
    setProductForm(emptyProductForm);
    setDeliveryDestinationForm(emptyDeliveryDestinationForm);
    setProductNotice("");
    setDeliveryDestinationNotice("");
    setOrderFileSearch("");
    setSellInStoreFilter("all");
    setSellInSearch("");
    setProductMasterDrafts([]);
    setDeliveryDestinationMasterDrafts([]);
    setIsEditingProductMaster(false);
    setIsEditingDeliveryDestinationMaster(false);
    setFileInputKey((current) => current + 1);
  }

  function addWholesalerOption(name: string) {
    const normalizedName = name.trim();

    if (!normalizedName) {
      return;
    }

    setCustomWholesalerOptions((current) =>
      current.includes(normalizedName) ? current : [...current, normalizedName],
    );
  }

  async function registerClient(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const normalizedName = clientName.trim();
    setClientNotice("");

    if (!normalizedName) {
      setClientNotice("クライアント名を入力してください。");
      return;
    }

    setIsSavingClient(true);
    const saveResult = await saveClient(normalizedName);
    setIsSavingClient(false);

    if (!saveResult.ok) {
      setClientNotice(saveResult.message);
      setNotice(saveResult.message);
      return;
    }

    setClients((current) => [...current, saveResult.client]);
    setSuppliers((current) => [...current, saveResult.supplier]);
    setSelectedClientId(saveResult.client.id);
    setSelectedSupplierId(saveResult.supplier.id);
    setClientMasterDrafts((current) =>
      isEditingClientMaster
        ? [...current, createClientMasterDraft(saveResult.client)]
        : current,
    );
    setClientName("");
    setPendingImport(null);
    setClientNotice(`${saveResult.client.name} を追加しました。`);
    setNotice(`${saveResult.client.name} を追加しました。${saveResult.message}`);
  }

  function startClientMasterEdit() {
    setClientMasterDrafts(clients.map(createClientMasterDraft));
    setClientNotice("");
    setIsEditingClientMaster(true);
  }

  function cancelClientMasterEdit() {
    setClientMasterDrafts([]);
    setIsEditingClientMaster(false);
    setClientNotice("クライアントマスタの編集をキャンセルしました。");
  }

  function changeShowEndedClients(show: boolean) {
    writeShowEndedClients(show);
    setShowEndedClients(show);

    // 終了したクライアントを選んだまま隠すと、選択肢に無いクライアントが選ばれた状態になるので、選び直す。
    if (!show && endedClientIds.includes(selectedClientId)) {
      handleClientChange(filterActiveClients(allClients, currentMonth)[0]?.id ?? "");
    }
  }

  function updateClientMasterDraft(index: number, patch: Partial<ClientMasterDraft>) {
    setClientMasterDrafts((current) =>
      current.map((draft, draftIndex) =>
        draftIndex === index ? { ...draft, ...patch } : draft,
      ),
    );
  }

  async function saveClientMasterDrafts() {
    const changedClients: Client[] = [];

    for (const draft of clientMasterDrafts) {
      const normalizedName = draft.name.trim();
      const fbpFeeRate = parseRatePercent(draft.fbpFeeRate.trim());
      const contractEndMonth = draft.contractEndMonth || null;
      const currentClient = allClients.find((client) => client.id === draft.id);

      if (!normalizedName) {
        setClientNotice("クライアント名を入力してください。");
        return;
      }

      if (fbpFeeRate === null || fbpFeeRate < 0) {
        setClientNotice(`${normalizedName} のFBP手数料率は0以上の数字で入力してください。`);
        return;
      }

      if (!currentClient) {
        continue;
      }

      if (
        currentClient.name !== normalizedName ||
        currentClient.fbpFeeRate !== fbpFeeRate ||
        currentClient.contractEndMonth !== contractEndMonth
      ) {
        changedClients.push({
          id: draft.id,
          name: normalizedName,
          fbpFeeRate,
          contractEndMonth,
        });
      }
    }

    if (changedClients.length === 0) {
      setClientNotice("変更はありません。");
      setIsEditingClientMaster(false);
      return;
    }

    setIsSavingClient(true);

    for (const client of changedClients) {
      const saveResult = await updateClient(client);

      if (!saveResult.ok) {
        setIsSavingClient(false);
        setClientNotice(saveResult.message);
        setNotice(saveResult.message);
        return;
      }
    }

    setIsSavingClient(false);
    setClients((current) =>
      current.map((client) => changedClients.find((nextClient) => nextClient.id === client.id) ?? client),
    );

    // いま選んでいるクライアントが終了して選択肢から外れるなら、選び直す。
    const selectedChange = changedClients.find((client) => client.id === selectedClientId);
    if (selectedChange && !showEndedClients && isClientEnded(selectedChange, currentMonth)) {
      const nextClient = filterActiveClients(allClients, currentMonth).find(
        (client) => !changedClients.some((changed) => changed.id === client.id && isClientEnded(changed, currentMonth)),
      );
      handleClientChange(nextClient?.id ?? "");
    }

    setClientMasterDrafts([]);
    setIsEditingClientMaster(false);
    setClientNotice(`${changedClients.length}件のクライアント情報を更新しました。`);
    setNotice(`${changedClients.length}件のクライアント情報を更新しました。`);
  }

  if (initialData.source === "error" && initialData.message === AUTH_PERMISSION_DENIED_MESSAGE) {
    return (
      <main className="min-h-screen bg-background py-8 pr-6 pl-44 text-foreground">
        <div className="mx-auto flex max-w-[1800px] flex-col gap-6">
          <header className="flex flex-col gap-3">
            <h1 className="text-4xl font-bold tracking-tight">{pageTitle}</h1>
          </header>
          <p className="text-sm">{AUTH_PERMISSION_DENIED_MESSAGE}</p>
          <MasterSidebar
            currentView={view}
            selectedClientId={selectedClientId}
            basePath={basePath}
          />
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-background py-8 pr-6 pl-44 text-foreground">
      <div className="mx-auto flex max-w-[1800px] flex-col gap-6">
        <header className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <h1 className="text-4xl font-bold tracking-tight">{pageTitle}</h1>
            <WorkbenchPageIntro view={view} />
          </div>
        </header>

        {notice ? (
          <div
            className={
              notice === AUTH_PERMISSION_DENIED_MESSAGE
                ? "rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
                : "rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm"
            }
          >
            {notice}
          </div>
        ) : null}

        {initialData.source !== "supabase" ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {initialData.message}
          </div>
        ) : null}

        {isDemoMode ? (
          <div className="rounded-lg border border-amber-300/60 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {initialData.message}
          </div>
        ) : null}

        {view === "orders" ? (
          <ClientSelectorBar
            clients={clients}
            selectedClientId={selectedClientId}
            fileInputKey={fileInputKey}
            isProcessingFile={isProcessingFile}
            isSavingImport={isSavingImport}
            onClientChange={handleClientChange}
            onFileChange={handleFileChange}
          />
        ) : null}

        {view === "orders" ? (
        <section className="grid gap-4 md:grid-cols-3">
          <SummaryCard label="受注件数" value={`${selectedOrders.length}件`} />
          <SummaryCard label="発送件数" value={`${shippedOrderCount}件`} />
          <SummaryCard label="発注書金額合計" value={`${totalAmount.toLocaleString()}円`} />
        </section>
        ) : null}

        <MasterSidebar
          currentView={view}
          selectedClientId={selectedClientId}
          basePath={basePath}
        />

        {view === "orders" ? (
        <section className="grid gap-4">
          <div className="flex flex-col gap-4">
            <Panel title="受注一覧" action={<OrderStatusLegend />}>
              <div className="grid gap-3 md:grid-cols-[1fr_180px_180px]">
                <Field>
                  <FieldLabel>検索</FieldLabel>
                  <SearchInput
                    value={orderSearch}
                    placeholder="発注番号・PDFファイル名・届け先"
                    onChange={setOrderSearch}
                  />
                </Field>
                <Field>
                  <FieldLabel>期間</FieldLabel>
                  <Select
                    items={[
                      { label: "すべて", value: "all" },
                      { label: "今月", value: "thisMonth" },
                      { label: "先月", value: "lastMonth" },
                      { label: "期間指定", value: "custom" },
                    ]}
                    value={orderPeriodFilter}
                    onValueChange={(value) =>
                      setOrderPeriodFilter((value ?? "all") as OrderPeriodFilter)
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="all">すべて</SelectItem>
                        <SelectItem value="thisMonth">今月</SelectItem>
                        <SelectItem value="lastMonth">先月</SelectItem>
                        <SelectItem value="custom">期間指定</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>ステータス</FieldLabel>
                  <Select
                    items={[
                      { label: "すべて", value: "all" },
                      { label: "取込済み", value: "imported" },
                      { label: "チェック済み", value: "confirmed" },
                      { label: "発送済み", value: "shipped" },
                    ]}
                    value={orderStatusFilter}
                    onValueChange={(value) => setOrderStatusFilter(value ?? "all")}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="all">すべて</SelectItem>
                        <SelectItem value="imported">取込済み</SelectItem>
                        <SelectItem value="confirmed">チェック済み</SelectItem>
                        <SelectItem value="shipped">発送済み</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              {orderPeriodFilter === "custom" ? (
                <div className="grid gap-3 md:grid-cols-[180px_180px]">
                  <Field>
                    <FieldLabel>開始日</FieldLabel>
                    <Input
                      type="date"
                      value={orderPeriodStart}
                      onChange={(event) => setOrderPeriodStart(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>終了日</FieldLabel>
                    <Input
                      type="date"
                      value={orderPeriodEnd}
                      onChange={(event) => setOrderPeriodEnd(event.target.value)}
                    />
                  </Field>
                </div>
              ) : null}

              {selectedOrders.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  まだ受注がありません。PDF発注書をアップロードしてください。
                </p>
              ) : filteredOrders.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  条件に一致する受注はありません。
                </p>
              ) : (
                <div className="flex flex-col gap-4">
                  {filteredOrders.map((order) => (
                    <OrderCard
                      key={order.id}
                      order={order}
                      storeName={getOrderStoreName(order, stores)}
                      stores={stores}
                      products={products}
                      isSaving={savingOrderId === order.id}
                      hasExportedCsv={csvExportedOrderIds.includes(order.id)}
                      onConfirm={() => updateOrderStatus(order.id, "confirm")}
                      onUndo={() => updateOrderStatus(order.id, "undo")}
                      onShip={() => updateOrderStatus(order.id, "ship")}
                      onDelete={() => deleteOrder(order.id)}
                      onExportCooola={() => exportCooolaCsv(order.id)}
                      onUpdateArrivalDueDate={(arrivalDueDate) =>
                        updateOrderArrivalDueDate(order.id, arrivalDueDate)
                      }
                      onUpdateStoreName={(storeName) => updateOrderStoreName(order.id, storeName)}
                    />
                  ))}
                </div>
              )}
            </Panel>

          </div>
        </section>
        ) : null}

        {view === "clients" ? (
          <section className="grid gap-4 xl:grid-cols-[minmax(360px,460px)_1fr]">
            <Panel title="クライアント登録" titleSize="lg">
              <form className="grid gap-3" onSubmit={registerClient}>
                <Field>
                  <FieldLabel>新規クライアント</FieldLabel>
                  <div className="flex gap-2">
                    <Input
                      value={clientName}
                      placeholder="クライアント名"
                      disabled={isSavingClient}
                      onChange={(event) => setClientName(event.target.value)}
                    />
                    <Button type="submit" disabled={isSavingClient}>
                      {isSavingClient ? "追加中..." : "追加"}
                    </Button>
                  </div>
                </Field>
                {clientNotice ? (
                  <p className="text-sm text-muted-foreground">{clientNotice}</p>
                ) : null}
              </form>
            </Panel>

            <Panel
              title="クライアント一覧"
              titleSize="lg"
              action={
                isEditingClientMaster ? (
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={isSavingClient}
                      onClick={saveClientMasterDrafts}
                    >
                      {isSavingClient ? "保存中..." : "保存"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSavingClient}
                      onClick={cancelClientMasterEdit}
                    >
                      キャンセル
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={clients.length === 0}
                    onClick={startClientMasterEdit}
                  >
                    編集
                  </Button>
                )
              }
            >
              {isEditingClientMaster ? (
                <p className="text-sm text-muted-foreground">
                  クライアント名とFBP手数料率をまとめて編集できます。8%の場合は 8 と入力してください。
                  契約が終わったクライアントは、契約終了月を入れると、その翌々月から画面の選択肢に出なくなります（記録は消えません）。
                </p>
              ) : null}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>クライアント名</TableHead>
                    <TableHead>FBP手数料率</TableHead>
                    {isEditingClientMaster || clients.some((client) => client.contractEndMonth) ? (
                      <TableHead>契約終了月</TableHead>
                    ) : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isEditingClientMaster
                    ? clientMasterDrafts.map((draft, index) => (
                        <TableRow key={draft.id}>
                          <TableCell>
                            <Input
                              value={draft.name}
                              onChange={(event) =>
                                updateClientMasterDraft(index, { name: event.target.value })
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <Input
                              value={draft.fbpFeeRate}
                              className="w-[120px]"
                              placeholder="8"
                              onChange={(event) =>
                                updateClientMasterDraft(index, { fbpFeeRate: event.target.value })
                              }
                            />
                          </TableCell>
                          <TableCell>
                            <Input
                              type="month"
                              value={draft.contractEndMonth}
                              className="w-[170px]"
                              aria-label={`${draft.name} の契約終了月`}
                              onChange={(event) =>
                                updateClientMasterDraft(index, { contractEndMonth: event.target.value })
                              }
                            />
                          </TableCell>
                        </TableRow>
                      ))
                    : clients.map((client) => (
                        <TableRow key={client.id}>
                          <TableCell>{client.name}</TableCell>
                          <TableCell>{formatNullableRate(client.fbpFeeRate)}</TableCell>
                          {clients.some((candidate) => candidate.contractEndMonth) ? (
                            <TableCell>
                              {client.contractEndMonth
                                ? isClientEnded(client, currentMonth)
                                  ? `${formatMonthJa(client.contractEndMonth)}（終了）`
                                  : `${formatMonthJa(client.contractEndMonth)}（${formatMonthJa(clientHiddenFromMonth(client.contractEndMonth))}から出なくなります）`
                                : ""}
                            </TableCell>
                          ) : null}
                        </TableRow>
                      ))}
                </TableBody>
              </Table>
              {endedClientIds.length > 0 && !isEditingClientMaster ? (
                <label className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={showEndedClients}
                    onChange={(event) => changeShowEndedClients(event.target.checked)}
                  />
                  終了したクライアントも表示する（{endedClientIds.length}件）
                </label>
              ) : null}
            </Panel>
          </section>
        ) : null}

        {view === "products" ? (
        <section className="grid gap-4 xl:grid-cols-[360px_1fr]">
          <Panel
            title={missingJans.length > 0 ? "未登録JANの商品登録" : "商品マスタ登録/更新"}
            titleSize="lg"
          >
            <p className="text-sm text-muted-foreground">
              {missingJans.length > 0
                ? "未登録JANがあるため、注文はまだ保存していません。商品を登録すると自動で再チェックします。"
                : "新規商品を登録できます。登録済み商品は商品マスタ右上の編集ボタンからまとめて更新できます。"}
            </p>
            <Field>
              <FieldLabel>登録先クライアント</FieldLabel>
              <Select
                items={clients.map((client) => ({
                  label: client.name,
                  value: client.id,
                }))}
                value={productRegistrationClientId}
                onValueChange={(value) => setProductRegistrationClientId(value ?? "")}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {clients.map((client) => (
                      <SelectItem key={client.id} value={client.id}>
                        {client.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                手入力登録とExcelアップロードは、このクライアントの商品マスタとして保存します。
              </p>
            </Field>
            {missingJans.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {missingJans.map((jan) => (
                  <Button
                    variant="outline"
                    size="sm"
                    key={jan}
                    type="button"
                    onClick={() => setProductForm({ ...emptyProductForm, jan })}
                  >
                    {jan}
                  </Button>
                ))}
              </div>
            ) : null}
            <FileUploadButton
              key={`product-master-${productMasterFileInputKey}`}
              accept=".xlsx,.xls"
              disabled={isSavingProduct || isImportingProductMaster}
              label={isImportingProductMaster ? "商品マスタExcelを取込中..." : "商品マスタExcelをアップロード"}
              description="商品マスタテンプレートの列名を読み取り、表示中クライアントの商品マスタへ登録します。"
              onFileChange={handleProductMasterExcelChange}
            />
            <ProductRegistrationForm
              form={productForm}
              clientId={productRegistrationClientId}
              isSaving={isSavingProduct}
              notice={productNotice}
              onChange={setProductForm}
              onImageNotice={setProductNotice}
              onSubmit={registerProduct}
            />
          </Panel>

          <Panel
            title="商品マスタ"
            titleSize="lg"
            action={
              isEditingProductMaster ? (
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={isSavingProduct}
                    onClick={saveProductMasterDrafts}
                  >
                    {isSavingProduct ? "保存中..." : "保存"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isSavingProduct}
                    onClick={cancelProductMasterEdit}
                  >
                    キャンセル
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={productPaginationTotalItems === 0 || isLoadingProductPage}
                    onClick={openProductMasterExportPanel}
                  >
                    Excel出力
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={products.length === 0 || isLoadingProductPage}
                    onClick={startProductMasterEdit}
                  >
                    編集
                  </Button>
                </div>
              )
            }
          >
            {productNotice ? <p className="text-sm text-muted-foreground">{productNotice}</p> : null}
            {view === "products" ? (
              <p className="text-sm text-muted-foreground">
                {isLoadingProductPage
                  ? "商品マスタを読み込んでいます..."
                  : `${productPaginationTotalItems.toLocaleString()}件中 ${products.length.toLocaleString()}件を表示しています。`}
              </p>
            ) : null}
            {isEditingProductMaster ? (
              <p className="text-sm text-muted-foreground">
                受注明細で使用されている商品は、過去の受注データを守るため削除できません。商品名・下代（税抜）・税率などの編集はできます。
              </p>
            ) : null}
            <div className="grid gap-3 md:grid-cols-[240px_minmax(0,1fr)]">
              <Field>
                <FieldLabel>クライアント</FieldLabel>
                <Select
                  items={[
                    { label: "すべて", value: "all" },
                    ...clients.map((client) => ({
                      label: client.name,
                      value: client.id,
                    })),
                  ]}
                  value={productClientFilter}
                  onValueChange={(value) => {
                    setProductClientFilter(value ?? "all");
                    setProductPage(0);
                  }}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">すべて</SelectItem>
                      {clients.map((client) => (
                        <SelectItem key={client.id} value={client.id}>
                          {client.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel>検索</FieldLabel>
                <SearchInput
                  value={productSearch}
                  placeholder="JANコード・商品名"
                  onChange={(value) => {
                    setProductSearch(value);
                    setProductPage(0);
                  }}
                />
              </Field>
            </div>
            {isProductExportPanelOpen ? (
              <div className="grid gap-4 rounded-lg border bg-muted/20 p-4">
                <div className="flex flex-col gap-1">
                  <h3 className="text-sm font-medium">Excel出力する商品を選択</h3>
                  <p className="text-xs text-muted-foreground">
                    クライアント名と商品名で絞り込み、チェックした商品だけをアップロード用フォーマットで出力します。
                  </p>
                </div>
                <div className="grid gap-3 md:grid-cols-[240px_minmax(0,1fr)]">
                  <Field>
                    <FieldLabel>クライアント</FieldLabel>
                    <Select
                      items={[
                        { label: "すべて", value: "all" },
                        ...clients.map((client) => ({
                          label: client.name,
                          value: client.id,
                        })),
                      ]}
                      value={productExportClientFilter}
                      onValueChange={(value) => setProductExportClientFilter(value ?? "all")}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="all">すべて</SelectItem>
                          {clients.map((client) => (
                            <SelectItem key={client.id} value={client.id}>
                              {client.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field>
                    <FieldLabel>商品名・JAN検索</FieldLabel>
                    <SearchInput
                      value={productExportSearch}
                      placeholder="商品名・JANコード"
                      onChange={setProductExportSearch}
                    />
                  </Field>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    候補 {exportCandidateProducts.length}件 / 選択 {selectedProductExportProducts.length}件
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={exportCandidateProducts.length === 0}
                      onClick={selectAllProductExportCandidates}
                    >
                      候補をすべて選択
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={selectedProductExportProducts.length === 0}
                      onClick={clearProductExportSelection}
                    >
                      選択解除
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={selectedProductExportProducts.length === 0}
                      onClick={exportProductMasterExcel}
                    >
                      選択商品をExcel出力
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setIsProductExportPanelOpen(false)}
                    >
                      閉じる
                    </Button>
                  </div>
                </div>
                <div className="max-h-[320px] overflow-auto rounded-md border bg-background">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-[56px]">選択</TableHead>
                        <TableHead>クライアント</TableHead>
                        <TableHead>商品名</TableHead>
                        <TableHead>JANコード</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {exportCandidateProducts.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={4} className="text-muted-foreground">
                            条件に合う商品がありません。
                          </TableCell>
                        </TableRow>
                      ) : (
                        exportCandidateProducts.map((product) => {
                          const productKey = buildProductKey(product.clientId, product.jan);

                          return (
                            <TableRow key={productKey}>
                              <TableCell>
                                <input
                                  type="checkbox"
                                  className="h-4 w-4"
                                  checked={selectedProductExportKeySet.has(productKey)}
                                  onChange={(event) =>
                                    toggleProductExportSelection(product, event.target.checked)
                                  }
                                  aria-label={`${product.name} をExcel出力対象にする`}
                                />
                              </TableCell>
                              <TableCell>{getClientName(product.clientId, allClients)}</TableCell>
                              <TableCell>{product.name}</TableCell>
                              <TableCell className="font-mono text-xs">{product.jan}</TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
              </div>
            ) : null}
            <div className="overflow-x-auto">
            <Table className="min-w-[3600px]">
                <TableHeader>
                  <TableRow>
                    {productMasterDisplayFields.map((field) => (
                      <TableHead
                        key={String(field.key)}
                        className={field.key === "productImagePath" ? "w-[140px]" : "min-w-[150px]"}
                      >
                        {field.label}
                      </TableHead>
                    ))}
                    {isEditingProductMaster ? <TableHead className="w-[240px]">削除</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isLoadingProductPage ? (
                    <TableRow>
                      <TableCell
                        colSpan={productMasterDisplayFields.length + (isEditingProductMaster ? 1 : 0)}
                        className="text-muted-foreground"
                      >
                        商品マスタを読み込んでいます...
                      </TableCell>
                    </TableRow>
                  ) : isEditingProductMaster
                    ? productMasterDrafts.map((draft, index) => (
                        <TableRow key={buildProductKey(draft.originalClientId, draft.originalJan)}>
                          {productMasterDisplayFields.map((field) => (
                            <ProductMasterTableCell
                              key={String(field.key)}
                              field={field}
                              value={
                                field.key === "productImagePath"
                                  ? draft.productImagePath
                                  : field.key === "payoutRate"
                                    ? formatComputedPayoutRateInput(
                                        Number(draft.wholesalePrice),
                                        draft.retailPrice.trim() ? Number(draft.retailPrice) : null,
                                      )
                                    : draft[field.key]
                              }
                              imageUrl={draft.productImageUrl}
                              unitValue={field.key === "unitVolumeL" ? draft.unitVolumeUnit : undefined}
                              clientId={draft.originalClientId}
                              jan={draft.jan || draft.originalJan}
                              isEditing
                              onChange={(value) =>
                                updateProductMasterDraft(index, {
                                  [field.key]: value,
                                } as Partial<ProductMasterDraft>)
                              }
                              onUnitChange={
                                field.key === "unitVolumeL"
                                  ? (unitVolumeUnit) =>
                                      updateProductMasterDraft(index, { unitVolumeUnit })
                                  : undefined
                              }
                              onImageChange={(path, url) =>
                                updateProductMasterDraft(index, {
                                  productImagePath: path,
                                  productImageUrl: url,
                                })
                              }
                              onImageNotice={setProductNotice}
                            />
                          ))}
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                variant="destructive"
                                size="icon-sm"
                                disabled={
                                  isSavingProduct ||
                                  usedProductKeys.has(buildProductKey(draft.originalClientId, draft.originalJan))
                                }
                                onClick={() => removeProductFromMaster(draft.originalClientId, draft.originalJan)}
                                aria-label={`${draft.originalJan} を削除`}
                                title={
                                  usedProductKeys.has(buildProductKey(draft.originalClientId, draft.originalJan))
                                    ? "受注明細で使用中のため削除できません"
                                    : "削除"
                                }
                              >
                                <Trash2 className="h-4 w-4" aria-hidden="true" />
                              </Button>
                              {usedProductKeys.has(buildProductKey(draft.originalClientId, draft.originalJan)) ? (
                                <span className="whitespace-nowrap text-xs text-muted-foreground">
                                  受注で使用中のため削除できません
                                </span>
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      ))
                    : pagedProducts.map((product) => (
                        <TableRow key={buildProductKey(product.clientId, product.jan)}>
                          {productMasterDisplayFields.map((field) => (
                            <ProductMasterTableCell
                              key={String(field.key)}
                              field={field}
                              value={
                                field.key === "productImagePath"
                                  ? product.productImagePath ?? ""
                                  : getProductMasterDisplayValue(product, field.key)
                              }
                              imageUrl={product.productImageUrl}
                              clientId={product.clientId}
                              jan={product.jan}
                              onImagePersist={(path, url) => persistListedProductImage(product, path, url)}
                              onImageUpload={(file) => handleListedProductImageUpload(product, file)}
                              onImageClear={() => handleListedProductImageClear(product)}
                            />
                          ))}
                        </TableRow>
                      ))}
                </TableBody>
            </Table>
            </div>
            <MasterPagination
              totalItems={productPaginationTotalItems}
              page={normalizedProductPage}
              onPageChange={setProductPage}
            />
          </Panel>
        </section>
        ) : null}

        {view === "payouts" ? (
          <section className="grid gap-4">
            <div className="grid gap-4 md:grid-cols-5">
              <SummaryCard
                label="下代金額"
                value={`${payoutWholesaleTotal.toLocaleString()}円`}
                description="下代単価 × 数量（下代単価は円単位）"
              />
              <SummaryCard
                label="月次振り込み"
                value={`${payoutTotal.toLocaleString()}円`}
                description="下代金額 - FBP手数料"
              />
              <SummaryCard
                label="FBP手数料"
                value={`${payoutFbpFeeTotal.toLocaleString()}円`}
                description="上代 × 数量 × FBP手数料率（合計後に四捨五入）"
              />
              <SummaryCard
                label="対象明細"
                value={`${payoutLines.length}件`}
                description="対象月の発送済み明細数"
              />
              <SummaryCard
                label="数量"
                value={`${payoutQtyTotal.toLocaleString()}点`}
                description="対象月の発送済み数量合計"
              />
            </div>

            {isDemoMode ? null : <PayoutReturnsNote clientId={selectedClientId} month={payoutMonth} />}

            <Panel
              title="注文詳細"
              titleSize="lg"
              action={
                <div className="grid gap-3 md:grid-cols-[240px_180px]">
                  <ClientSelectField
                    clients={clients}
                    selectedClientId={selectedClientId}
                    onClientChange={handleClientChange}
                  />
                  <Field>
                    <FieldLabel>対象月</FieldLabel>
                    <Input
                      type="month"
                      value={payoutMonth}
                      className="w-full"
                      onChange={(event) => setPayoutMonth(event.target.value)}
                    />
                  </Field>
                </div>
              }
            >
              <p className="text-sm text-muted-foreground">
                選択中クライアントの発送済み受注を、到着指定日の月で集計します。月次振り込みは
                下代金額 - FBP手数料 で算出します。下代金額は円単位の下代単価 × 数量、FBP手数料は
                上代（税抜） × 数量 × FBP手数料率を合計後に四捨五入します。
                現在のFBP手数料率は {formatNullableRate(selectedClient?.fbpFeeRate ?? null)} です。
              </p>
              {payoutIssueCount > 0 ? (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  上代（税抜）・仕切価格が商品マスタに未設定の明細があります。商品マスタを確認してください。
                </p>
              ) : null}
              <div className="overflow-x-auto">
                <Table className="min-w-[1120px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>到着指定日</TableHead>
                      <TableHead>発注番号</TableHead>
                      <TableHead>JAN</TableHead>
                      <TableHead>商品名</TableHead>
                      <TableHead>数量</TableHead>
                      <TableHead>上代（税抜）</TableHead>
                      <TableHead>掛け率</TableHead>
                      <TableHead>振込額</TableHead>
                      <TableHead>状態</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {payoutLines.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={9} className="text-muted-foreground">
                          対象月の発送済み受注はありません。
                        </TableCell>
                      </TableRow>
                    ) : (
                      payoutLines.map((row) => (
                        <TableRow key={`${row.order.id}-${row.line.id}`}>
                          <TableCell>{row.order.arrivalDueDate || "-"}</TableCell>
                          <TableCell>{row.order.orderNo}</TableCell>
                          <TableCell className="font-mono text-xs">{row.line.jan}</TableCell>
                          <TableCell>{row.product?.name ?? "未登録"}</TableCell>
                          <TableCell>{row.line.qty}</TableCell>
                          <TableCell>{formatNullableCurrency(row.retailPrice)}</TableCell>
                          <TableCell>{formatNullableRate(row.payoutRate)}</TableCell>
                          <TableCell>
                            {row.payoutAmount === null
                              ? "未計算"
                              : `${row.payoutAmount.toLocaleString()}円`}
                          </TableCell>
                          <TableCell>
                            {row.payoutAmount === null ? (
                              <Badge variant="secondary" className="border border-amber-200 bg-amber-100 text-amber-900">
                                要対応
                              </Badge>
                            ) : (
                              <Badge variant="secondary">計算済み</Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </Panel>
          </section>
        ) : null}

        {view === "sellIn" ? (
          <section className="grid gap-4">
            <div className="grid gap-4 md:grid-cols-5">
              <SummaryCard
                label="発注件数"
                value={`${sellInOrderCount.toLocaleString()}件`}
                diff={
                  sellInPaceDiffs && {
                    value: sellInPaceDiffs.orderCount,
                    format: (value) => `${formatSignedNumber(value)}件`,
                  }
                }
              />
              <SummaryCard
                label="数量合計"
                value={`${sellInTotals.qty.toLocaleString()}点`}
                diff={
                  sellInPaceDiffs && {
                    value: sellInPaceDiffs.qty,
                    format: (value) => `${formatSignedNumber(value)}点`,
                  }
                }
              />
              <SummaryCard
                label="下代"
                value={formatNullableCurrency(sellInTotals.wholesaleAmount)}
                diff={
                  sellInPaceDiffs && {
                    value: sellInPaceDiffs.wholesaleAmount,
                    format: (value) => `${formatSignedNumber(value)}円`,
                  }
                }
              />
              <SummaryCard
                label="上代"
                value={formatNullableCurrency(sellInTotals.retailAmount)}
                diff={
                  sellInPaceDiffs && {
                    value: sellInPaceDiffs.retailAmount,
                    format: (value) => `${formatSignedNumber(value)}円`,
                  }
                }
              />
              <SummaryCard label="要対応" value={`${sellInTotals.issueCount}件`} />
            </div>

            <Panel
              action={
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" onClick={exportSellInCsv}>
                    CSV出力
                  </Button>
                  <Button type="button" onClick={exportSellInExcel}>
                    Excel出力
                  </Button>
                </div>
              }
            >
              <div className="grid gap-3 md:grid-cols-[1.2fr_1fr_1fr_1fr_1.5fr]">
                <ClientSelectField
                  clients={clients}
                  selectedClientId={selectedClientId}
                  onClientChange={handleClientChange}
                />
                <Field>
                  <FieldLabel>開始日</FieldLabel>
                  <Input
                    type="date"
                    value={sellInPeriodStart}
                    onChange={(event) => {
                      setSellInPeriodStart(event.target.value);
                      setSellInStoreFilter("all");
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel>終了日</FieldLabel>
                  <Input
                    type="date"
                    value={sellInPeriodEnd}
                    onChange={(event) => {
                      setSellInPeriodEnd(event.target.value);
                      setSellInStoreFilter("all");
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel>店舗</FieldLabel>
                  <select
                    key={`${sellInPeriodStart}:${sellInPeriodEnd}:${sellInSearch}:${sellInStores.join("|")}`}
                    className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                    value={sellInStoreFilter}
                    onChange={(event) => setSellInStoreFilter(event.target.value)}
                  >
                    <option value="all">すべて</option>
                    {sellInStores.map((store) => (
                      <option key={store} value={store}>
                        {store}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field>
                  <FieldLabel>JAN / 商品名</FieldLabel>
                  <Input
                    value={sellInSearch}
                    placeholder="JAN・商品名で検索"
                    onChange={(event) => setSellInSearch(event.target.value)}
                  />
                </Field>
              </div>
              <SellInCharts
                dailyRows={sellInDailyChartRows}
                productRows={sellInProductChartRows}
              />
              {sellInTotals.issueCount > 0 ? (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  商品未登録、または価格未設定の行があります。商品マスタを確認してください。
                </p>
              ) : null}
              <div className="overflow-x-auto">
                <Table className="min-w-[980px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>日付</TableHead>
                      <TableHead>店舗</TableHead>
                      <TableHead>JAN</TableHead>
                      <TableHead>商品名</TableHead>
                      <TableHead>発注件数</TableHead>
                      <TableHead>数量</TableHead>
                      <TableHead>下代</TableHead>
                      <TableHead>上代</TableHead>
                      <TableHead>状態</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sellInRows.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={9} className="text-muted-foreground">
                          対象期間に発注日が入る受注がありません。着荷指定日だけが期間内の受注は、発注日の月で確認してください。
                        </TableCell>
                      </TableRow>
                    ) : (
                      sellInRows.map((row) => (
                        <TableRow key={`${row.date}-${row.storeName}-${row.jan}`}>
                          <TableCell>{row.date}</TableCell>
                          <TableCell>{row.storeName}</TableCell>
                          <TableCell className="font-mono text-xs">{row.jan}</TableCell>
                          <TableCell>{row.productName}</TableCell>
                          <TableCell>{row.orderCount.toLocaleString()}</TableCell>
                          <TableCell>{row.qty.toLocaleString()}</TableCell>
                          <TableCell>{formatNullableCurrency(row.wholesaleAmount)}</TableCell>
                          <TableCell>{formatNullableCurrency(row.retailAmount)}</TableCell>
                          <TableCell>
                            {row.hasIssue ? (
                              <Badge variant="secondary" className="border border-amber-200 bg-amber-100 text-amber-900">
                                要対応
                              </Badge>
                            ) : (
                              <Badge variant="secondary">計算済み</Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </Panel>
          </section>
        ) : null}

        {view === "stores" ? (
          <section className="grid min-h-[calc(100vh-14rem)] gap-4 xl:grid-cols-[280px_minmax(0,1fr)] xl:items-stretch">
            <Panel
              title="小売企業リスト"
              titleSize="lg"
              className="flex min-h-0 flex-col"
              contentClassName="flex min-h-0 flex-1 flex-col gap-4"
            >
              {isEditingStoreMaster ? (
                <>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={isSavingStore}
                      onClick={saveStoreMasterDrafts}
                    >
                      {isSavingStore ? "保存中..." : "保存"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isSavingStore}
                      onClick={cancelStoreMasterEdit}
                    >
                      キャンセル
                    </Button>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    右の表で小売企業名と別名を編集できます。
                  </p>
                </>
              ) : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="w-fit"
                    disabled={stores.length === 0}
                    onClick={startStoreMasterEdit}
                  >
                    小売企業編集
                  </Button>
                  <Input
                    value={storeChainFilter}
                    placeholder="企業名で検索"
                    onChange={(event) => setStoreChainFilter(event.target.value)}
                  />
                  <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border">
                    {stores.length === 0 ? (
                      <p className="px-3 py-4 text-sm text-muted-foreground">
                        小売企業がありません。
                      </p>
                    ) : filteredStoreChains.length === 0 ? (
                      <p className="px-3 py-4 text-sm text-muted-foreground">
                        条件に一致する企業がありません。
                      </p>
                    ) : (
                      filteredStoreChains.map((store) => {
                        const locationCount = storeLocationsByChain.get(store.name)?.length ?? 0;
                        const isSelected = selectedStoreChain === store.name;

                        return (
                          <button
                            key={store.id}
                            type="button"
                            onClick={() => handleStoreChainSelect(store.name)}
                            className={`flex w-full items-center justify-between gap-2 border-b px-3 py-3 text-left text-sm transition-colors last:border-b-0 ${
                              isSelected
                                ? "bg-primary/10 font-medium text-primary"
                                : "hover:bg-muted/50"
                            }`}
                          >
                            <span>{store.name}</span>
                            <Badge variant={locationCount > 0 ? "secondary" : "outline"}>
                              {locationCount > 0 ? `${locationCount}店` : "未連携"}
                            </Badge>
                          </button>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </Panel>

            <Panel
              title={
                isEditingStoreMaster
                  ? "小売企業編集"
                  : selectedStoreChain
                    ? `${selectedStoreChain} 店舗一覧`
                    : "店舗一覧"
              }
              titleSize="lg"
              className="flex min-h-0 flex-col"
              contentClassName="flex min-h-0 flex-1 flex-col gap-4"
              action={
                !isEditingStoreMaster && isOfficialStoreChainName(selectedStoreChain) ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isSyncingStoreLocations}
                    onClick={() => void handleOfficialStoreSync(selectedStoreChain)}
                  >
                    {isSyncingStoreLocations ? "取得中..." : "公式サイトから更新"}
                  </Button>
                ) : undefined
              }
            >
              {isEditingStoreMaster ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    小売企業名と、備考欄/OCRで拾った別名候補をまとめて編集できます。
                  </p>
                  {stores.length === 0 ? (
                    <p className="text-sm text-muted-foreground">小売企業はまだありません。</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table className="min-w-[760px]">
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-[240px]">小売企業名</TableHead>
                            <TableHead>別名・OCR候補</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {storeMasterDrafts.map((draft, index) => (
                            <TableRow key={draft.id}>
                              <TableCell>
                                <Input
                                  value={draft.name}
                                  onChange={(event) =>
                                    updateStoreMasterDraft(index, { name: event.target.value })
                                  }
                                />
                              </TableCell>
                              <TableCell>
                                <Input
                                  value={draft.aliases}
                                  onChange={(event) =>
                                    updateStoreMasterDraft(index, { aliases: event.target.value })
                                  }
                                />
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </>
              ) : !hasSyncedStoreChains ? (
                <p className="text-sm text-muted-foreground">
                  店舗導入して同期した後に、個別店舗の一覧と住所が表示されます。
                </p>
              ) : selectedStoreChain ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    {selectedChainStoreLocations.length.toLocaleString()}店を表示
                  </p>

                  {storeLocationSyncNotice ? (
                    <p
                      className={`text-sm ${
                        storeLocationSyncNotice.includes("失敗") ||
                        storeLocationSyncNotice.includes("確認できません") ||
                        storeLocationSyncNotice.includes("未設定")
                          ? "text-destructive"
                          : "text-muted-foreground"
                      }`}
                    >
                      {storeLocationSyncNotice}
                    </p>
                  ) : null}

                  <Input
                    value={storeLocationSearch}
                    placeholder="店舗名・店舗コード・住所で検索"
                    onChange={(event) => setStoreLocationSearch(event.target.value)}
                  />
                  {selectedChainStoreLocations.length === 0 ? (
                    <p className="rounded-lg border px-4 py-8 text-center text-sm text-muted-foreground">
                      {storeLocationSearch.trim()
                        ? "条件に一致する店舗がありません。"
                        : isOfficialStoreChainName(selectedStoreChain)
                          ? `${selectedStoreChain}店舗が未登録です。「公式サイトから更新」を押してください。`
                          : "この小売企業の個別店舗データはまだありません。"}
                    </p>
                  ) : (
                    <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border">
                      <Table className="w-full table-fixed">
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-[11%]">店舗コード</TableHead>
                            <TableHead className="w-[22%]">店舗名</TableHead>
                            <TableHead className="w-[9%]">郵便番号</TableHead>
                            <TableHead className="w-[44%]">住所</TableHead>
                            <TableHead className="w-[14%]">電話</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {selectedChainStoreLocations.map((location) => (
                            <TableRow key={location.storeCode}>
                              <TableCell className="font-mono text-xs">
                                {location.storeCode}
                              </TableCell>
                              <TableCell className="font-medium">{location.storeName}</TableCell>
                              <TableCell>{location.postalCode || "-"}</TableCell>
                              <TableCell className="whitespace-normal break-words">
                                {location.address || "-"}
                              </TableCell>
                              <TableCell>{location.tel || "-"}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  店舗導入して同期した後に、個別店舗の一覧と住所が表示されます。
                </p>
              )}
            </Panel>
          </section>
        ) : null}

        {view === "storeIntroductions" ? (
          <section className="grid gap-4">
            <StoreIntroductionPanel
              clientId={selectedClientId}
              initialDataClientId={initialStoreIntroductionClientId}
              clients={clients}
              onClientChange={handleClientChange}
              products={products}
              stores={stores}
              storeLocations={storeLocations}
              initialImports={initialData.storeIntroductionImports}
              initialEntries={initialData.storeIntroductionEntries}
              onStoreLocationsRefresh={async () => {
                const locations = await readStoreLocationRecords();
                setStoreLocations(locations);
              }}
            />
            <PosSellingStoresSection clientId={selectedClientId} />
          </section>
        ) : null}

        {view === "sellOut" ? (
          <SelloutPanel
            clientId={selectedClientId}
            initialDataClientId={initialSelloutClientId}
            clients={clients}
            products={products}
            onClientChange={handleClientChange}
            initialEntries={initialData.selloutEntries}
          />
        ) : null}

        {view === "billing" ? <BillingPanel /> : null}

        {view === "returns" ? <ReturnsPanel /> : null}

        {view === "sellOutFiles" ? (
          <SelloutFilesPanel
            clientId={selectedClientId}
            initialDataClientId={initialSelloutClientId}
            clients={clients}
            onClientChange={handleClientChange}
            initialImports={initialData.selloutImports}
          />
        ) : null}

        {view === "deliveryDestinations" ? (
        <section className="grid gap-4 xl:grid-cols-[360px_1fr]">
          <Panel title="配送先マスタ登録" titleSize="lg">
            <FileUploadButton
              key={deliveryDestinationFileInputKey}
              label="配送先一覧をアップロード"
              description="問屋からもらったExcel、CSVファイルを一括登録できます。"
              accept=".csv,.xlsx,.xls,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={isSavingDeliveryDestination}
              fullWidth
              onFileChange={importDeliveryDestinationsFromFile}
            />
            <DeliveryDestinationRegistrationForm
              form={deliveryDestinationForm}
              isSaving={isSavingDeliveryDestination}
              notice={deliveryDestinationNotice}
              wholesalerOptions={selectedWholesalerOptions}
              onChange={setDeliveryDestinationForm}
              onAddWholesaler={addWholesalerOption}
              onSubmit={registerDeliveryDestination}
            />
          </Panel>

          <Panel
            title="配送先マスタ"
            titleSize="lg"
            action={
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Select
                  items={[
                    { label: "すべて", value: "all" },
                    ...selectedWholesalerOptions.map((name) => ({ label: name, value: name })),
                  ]}
                  value={deliveryWholesalerFilter}
                  onValueChange={(value) => {
                    setDeliveryWholesalerFilter(value ?? "all");
                    setDeliveryDestinationPage(0);
                  }}
                >
                  <SelectTrigger className="w-24">
                    <ListFilter className="h-4 w-4" aria-hidden="true" />
                    <span className="sr-only">問屋名で絞り込み</span>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">すべて</SelectItem>
                      {selectedWholesalerOptions.map((name) => (
                        <SelectItem key={name} value={name}>
                          {name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {isEditingDeliveryDestinationMaster ? (
                  <>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isSavingDeliveryDestination}
                    onClick={saveDeliveryDestinationMasterDrafts}
                  >
                    {isSavingDeliveryDestination ? "保存中..." : "保存"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isSavingDeliveryDestination}
                    onClick={cancelDeliveryDestinationMasterEdit}
                  >
                    キャンセル
                  </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={selectedDeliveryDestinations.length === 0}
                    onClick={startDeliveryDestinationMasterEdit}
                  >
                    編集
                  </Button>
                )}
              </div>
            }
          >
            <div className="flex flex-col gap-2">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>コード</TableHead>
                    <TableHead>問屋名</TableHead>
                    <TableHead>配送先名</TableHead>
                    <TableHead>住所</TableHead>
                    <TableHead>TEL</TableHead>
                    <TableHead>別名/OCR候補</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(isEditingDeliveryDestinationMaster
                    ? deliveryDestinationMasterDrafts
                    : pagedDeliveryDestinations
                  ).map((destination, index) => (
                    <TableRow
                      key={getDeliveryDestinationRowKey(destination)}
                    >
                      <TableCell className="font-mono text-xs">{destination.code}</TableCell>
                      <TableCell>
                        {isEditingDeliveryDestinationMaster ? (
                          <WholesalerSelect
                            value={getDeliveryDestinationWholesalerValue(destination)}
                            options={selectedWholesalerOptions}
                            onChange={(wholesalerName) =>
                              updateDeliveryDestinationMasterDraft(index, { wholesalerName })
                            }
                          />
                        ) : (
                          getDeliveryDestinationWholesalerValue(destination) || "-"
                        )}
                      </TableCell>
                      <TableCell>
                        {isEditingDeliveryDestinationMaster ? (
                          <Input
                            value={destination.name}
                            onChange={(event) =>
                              updateDeliveryDestinationMasterDraft(index, {
                                name: event.target.value,
                              })
                            }
                          />
                        ) : (
                          destination.name
                        )}
                      </TableCell>
                      <TableCell>
                        {isEditingDeliveryDestinationMaster ? (
                          <div className="grid gap-2">
                            <Input
                              value={destination.postalCode}
                              placeholder="郵便番号"
                              onChange={(event) =>
                                updateDeliveryDestinationMasterDraft(index, {
                                  postalCode: event.target.value,
                                })
                              }
                            />
                            <Input
                              value={destination.address1}
                              placeholder="住所1"
                              onChange={(event) =>
                                updateDeliveryDestinationMasterDraft(index, {
                                  address1: event.target.value,
                                })
                              }
                            />
                            <Input
                              value={destination.address2}
                              placeholder="住所2"
                              onChange={(event) =>
                                updateDeliveryDestinationMasterDraft(index, {
                                  address2: event.target.value,
                                })
                              }
                            />
                            <Input
                              value={destination.address3}
                              placeholder="住所3"
                              onChange={(event) =>
                                updateDeliveryDestinationMasterDraft(index, {
                                  address3: event.target.value,
                                })
                              }
                            />
                          </div>
                        ) : (
                          [destination.postalCode, destination.address1].filter(Boolean).join(" ")
                        )}
                      </TableCell>
                      <TableCell>
                        {isEditingDeliveryDestinationMaster ? (
                          <Input
                            value={destination.tel}
                            onChange={(event) =>
                              updateDeliveryDestinationMasterDraft(index, {
                                tel: event.target.value,
                              })
                            }
                          />
                        ) : (
                          destination.tel
                        )}
                      </TableCell>
                      <TableCell>
                        {isEditingDeliveryDestinationMaster ? (
                          <Input
                            value={getDeliveryDestinationAliasesValue(destination)}
                            placeholder="別名・OCR候補"
                            onChange={(event) =>
                              updateDeliveryDestinationMasterDraft(index, {
                                aliases: event.target.value,
                              })
                            }
                          />
                        ) : (
                          getDeliveryDestinationAliasesValue(destination)
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <MasterPagination
                totalItems={filteredDeliveryDestinations.length}
                page={normalizedDeliveryDestinationPage}
                onPageChange={setDeliveryDestinationPage}
              />
            </div>
          </Panel>
        </section>
        ) : null}

        {view === "orderFiles" ? (
        <section className="grid gap-4">
          <Panel
            title="発注書一覧"
            action={
              <div className="grid gap-3 md:grid-cols-[minmax(220px,280px)_minmax(220px,320px)]">
                <ClientSelectField
                  clients={clients}
                  selectedClientId={selectedClientId}
                  onClientChange={handleClientChange}
                />
                <Field>
                  <FieldLabel>受注番号検索</FieldLabel>
                  <Input
                    value={orderFileSearch}
                    className="w-full"
                    placeholder="受注番号・ファイル名"
                    onChange={(event) => setOrderFileSearch(event.target.value)}
                  />
                </Field>
              </div>
            }
          >
            <p className="text-sm text-muted-foreground">
              {getClientName(selectedClientId, allClients)} の取込成功した発注書のみ表示しています。取込に失敗したファイルは「取込履歴」で確認できます。同じファイルを複数回取り込んだ場合は、最新の1件だけを表示します。
            </p>
            {savedImportBatches.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                このクライアントのアップロード済み発注書はまだありません。
              </p>
            ) : filteredOrderFiles.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                受注番号・ファイル名に一致する発注書はありません。
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>受注番号</TableHead>
                    <TableHead>元ファイル</TableHead>
                    <TableHead>ステータス</TableHead>
                    <TableHead>取込日時</TableHead>
                    <TableHead>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredOrderFiles.map((batch) => {
                    const relatedOrders = getOrdersForImportBatch(batch, selectedOrders);

                    return (
                    <TableRow key={batch.id}>
                      <TableCell>
                        {relatedOrders.length > 0
                          ? relatedOrders.map((order) => order.orderNo).join("、")
                          : "-"}
                      </TableCell>
                      <TableCell>
                        {batch.fileName || "-"}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={batch.status} />
                      </TableCell>
                      <TableCell>
                        {new Date(batch.importedAt).toLocaleString("ja-JP")}
                      </TableCell>
                      <TableCell>
                        {batch.fileUrl || batch.fileStoragePath ? (
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => openOrderFile(batch.fileStoragePath, batch.fileUrl)}
                            >
                              表示
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                downloadOrderFile(batch.fileStoragePath, batch.fileUrl, batch.fileName)
                              }
                            >
                              ダウンロード
                            </Button>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">ファイルなし</span>
                        )}
                      </TableCell>
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Panel>
        </section>
        ) : null}

        {view === "history" ? (
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-4">
          <Panel title="取込履歴">
            {selectedImportBatches.length === 0 ? (
              <p className="text-sm text-muted-foreground">取込履歴はまだありません。</p>
            ) : (
              <div className="flex flex-col gap-2">
                {selectedImportBatches.map((batch) => (
                  <Card size="sm" key={batch.id}>
                    <CardContent>
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          {batch.fileUrl ? (
                            <a
                              href={batch.fileUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="font-medium text-primary underline-offset-4 hover:underline"
                            >
                              {batch.fileName}
                            </a>
                          ) : (
                            <span className="font-medium">{batch.fileName}</span>
                          )}
                          <StatusBadge status={batch.status} />
                        </div>
                        <p className="text-muted-foreground">
                          {new Date(batch.importedAt).toLocaleString("ja-JP")} / エラー{" "}
                          {batch.errors.length}件
                        </p>
                        <p className="text-sm text-muted-foreground">
                          {formatOperatorLabel(batch.operatorName)}
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </Panel>
          <Panel title="チェック履歴">
            {checkedHistoryOrders.length === 0 ? (
              <p className="text-sm text-muted-foreground">チェック履歴はまだありません。</p>
            ) : (
              <div className="flex flex-col gap-2">
                {checkedHistoryOrders.map((order) => (
                  <Card size="sm" key={`checked-${order.id}`}>
                    <CardContent>
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">発注番号 {order.orderNo}</span>
                          <StatusBadge status={order.status} />
                        </div>
                        <p className="text-muted-foreground">
                          {new Date(order.importedAt).toLocaleString("ja-JP")}
                          {order.sourceFile ? ` / ${order.sourceFile}` : ""}
                        </p>
                        <p className="text-sm text-muted-foreground">
                          {formatOperatorLabel(order.checkedByName)}
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </Panel>
          <Panel title="送信履歴">
            {sentHistoryOrders.length === 0 ? (
              <p className="text-sm text-muted-foreground">送信履歴はまだありません。</p>
            ) : (
              <div className="flex flex-col gap-2">
                {sentHistoryOrders.map((order) => (
                  <Card size="sm" key={`sent-${order.id}`}>
                    <CardContent>
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">発注番号 {order.orderNo}</span>
                          <StatusBadge status={order.status} />
                        </div>
                        <p className="text-muted-foreground">
                          {new Date(order.importedAt).toLocaleString("ja-JP")}
                          {order.sourceFile ? ` / ${order.sourceFile}` : ""}
                        </p>
                        <p className="text-sm text-muted-foreground">
                          {formatOperatorLabel(order.shippedByName)}
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </Panel>
          <Panel title="削除履歴">
            {selectedDeletionLogs.length === 0 ? (
              <p className="text-sm text-muted-foreground">削除履歴はまだありません。</p>
            ) : (
              <div className="flex flex-col gap-2">
                {selectedDeletionLogs.map((log) => (
                  <Card size="sm" key={log.id}>
                    <CardContent>
                      <div className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">
                            {log.orderNo ? `発注番号 ${log.orderNo}` : getDeletionTargetLabel(log.targetType)}
                          </span>
                          {log.orderStatus ? <StatusBadge status={log.orderStatus} /> : null}
                        </div>
                        <p className="text-muted-foreground">
                          {new Date(log.deletedAt).toLocaleString("ja-JP")}
                          {log.fileName ? ` / ${log.fileName}` : ""}
                        </p>
                        <p className="text-sm text-muted-foreground">
                          {formatOperatorLabel(log.operatorName)}
                          {log.lineCount != null ? ` / 明細 ${log.lineCount}件` : ""}
                        </p>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </Panel>
        </section>
        ) : null}
      </div>
      {officialStoreSyncPrompt ? (
        <OfficialStoreSyncDialog
          prompt={officialStoreSyncPrompt}
          isSaving={isSyncingStoreLocations}
          onCancel={() => {
            setOfficialStoreSyncPrompt(null);
            autoSyncedHandsRef.current = false;
          }}
          onConfirm={() => void confirmOfficialStoreSync()}
        />
      ) : null}
    </main>
  );
}

function OfficialStoreSyncDialog({
  prompt,
  isSaving,
  onCancel,
  onConfirm,
}: {
  prompt: {
    chainName: OfficialStoreChainName;
    newStoreCount: number;
    officialCount: number;
    currentCount: number;
    sampleStoreNames: string[];
  };
  isSaving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="official-store-sync-title"
        className="w-full max-w-md rounded-xl border bg-background p-6 shadow-xl"
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
            <div className="flex flex-col gap-2">
              <h2 id="official-store-sync-title" className="text-lg font-semibold">
                公式サイトに新しく{prompt.newStoreCount}店舗が追加されています
              </h2>
              <p className="text-sm text-muted-foreground">
                {prompt.chainName}の店舗マスタ（現在 {prompt.currentCount}店）に対し、公式サイトは
                {prompt.officialCount}店舗です。店舗マスタにも登録してよろしいですか？
              </p>
              {prompt.sampleStoreNames.length > 0 ? (
                <p className="text-sm text-muted-foreground">
                  例: {prompt.sampleStoreNames.join("、")}
                  {prompt.newStoreCount > prompt.sampleStoreNames.length ? " ほか" : ""}
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={isSaving} onClick={onCancel}>
              キャンセル
            </Button>
            <Button type="button" disabled={isSaving} onClick={onConfirm}>
              {isSaving ? "登録中..." : "登録する"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function SummaryCard({
  label,
  value,
  description,
  diff,
}: {
  label: string;
  value: string;
  description?: string;
  /** null を渡すと月ぴったりの期間でないため前月ペース比を出さない。value が null なら前月実績なし。 */
  diff?: { value: number | null; format: (value: number) => string } | null;
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl">{value}</CardTitle>
        {diff ? (
          diff.value === null ? (
            <CardDescription className="text-xs">前月ペース比 —</CardDescription>
          ) : (
            <p className={`text-xs font-medium ${getPaceDiffToneClass(diff.value)}`}>
              前月ペース比 {diff.format(diff.value)}
            </p>
          )
        ) : null}
        {description ? (
          <CardDescription className="text-xs">{description}</CardDescription>
        ) : null}
      </CardHeader>
    </Card>
  );
}

function SellInCharts({
  dailyRows,
  productRows,
}: {
  dailyRows: SellInChartRow[];
  productRows: SellInChartRow[];
}) {
  const maxDailyWholesaleAmount = Math.max(
    ...dailyRows.map((row) => row.wholesaleAmount ?? 0),
    1,
  );
  const dailyWholesaleScaleMax = getNiceChartMax(maxDailyWholesaleAmount);

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">日別下代売上推移</CardTitle>
        </CardHeader>
        <CardContent>
          {dailyRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">表示できるデータがありません。</p>
          ) : (
            <div className="grid grid-cols-[44px_minmax(0,1fr)] gap-2">
              <div className="flex min-h-52 flex-col justify-between pb-6 text-right text-[10px] text-muted-foreground">
                <span>{formatChartAmount(dailyWholesaleScaleMax)}</span>
                <span>{formatChartAmount(Math.floor(dailyWholesaleScaleMax / 2))}</span>
                <span>0</span>
              </div>
              <div className="relative">
                <div className="overflow-x-auto pb-8">
                  <div className="relative flex min-h-64 min-w-[1040px] items-end gap-2 border-b pb-8 pt-8">
                    <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-border" />
                    <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-border" />
                    {dailyRows.map((row) => {
                      const wholesaleAmount = row.wholesaleAmount ?? 0;
                      const height = wholesaleAmount > 0
                        ? Math.max((wholesaleAmount / dailyWholesaleScaleMax) * 144, 48)
                        : 0;

                      return (
                        <div key={row.label} className="flex min-w-[30px] flex-1 flex-col items-center gap-1 text-xs">
                          <div
                            className={`group relative w-full min-w-[24px] rounded-t ${
                              wholesaleAmount > 0 ? "bg-blue-600 shadow-sm" : "bg-transparent"
                            }`}
                            style={{ height: `${height}px` }}
                          >
                            {wholesaleAmount > 0 ? (
                              <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded border bg-popover px-2 py-1 text-[13px] font-normal text-popover-foreground shadow-md group-hover:block">
                                {formatNullableCurrency(row.wholesaleAmount)}
                              </div>
                            ) : null}
                          </div>
                          <div className="whitespace-nowrap text-[10px] text-muted-foreground">
                            {formatChartDateLabel(row.label)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="pointer-events-none absolute right-3 bottom-3 flex justify-end">
                  <span className="rounded-full border bg-background px-2 py-1 text-xs text-muted-foreground shadow-sm">
                    スクロールできます →
                  </span>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">商品別発注数量ランキング</CardTitle>
        </CardHeader>
        <CardContent>
          {productRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">表示できるデータがありません。</p>
          ) : (
            <div className="flex flex-col gap-3">
              {productRows.map((row) => {
                const maxQty = Math.max(...productRows.map((candidate) => candidate.qty), 1);
                const width = Math.max((row.qty / maxQty) * 100, row.qty > 0 ? 6 : 1);

                return (
                  <div key={row.label} className="grid gap-1.5">
                    <div className="truncate text-xs font-medium text-foreground">{row.label}</div>
                    <div className="relative h-[18px] overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-emerald-700" style={{ width: `${width}%` }} />
                      <div className="absolute inset-y-0 left-0 flex items-center rounded-full bg-emerald-900 px-3 text-xs font-bold text-white">
                        <span className="shrink-0">
                          {row.qty.toLocaleString()}点 / 下代 {formatNullableCurrency(row.wholesaleAmount)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function OrderStatusLegend() {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
      <LegendItem className="bg-red-50 ring-red-200" label="赤色: チェック必要" />
      <LegendItem className="bg-yellow-100 ring-yellow-300" label="黄色: 発送が必要" />
      <LegendItem className="bg-slate-100 ring-slate-200" label="グレー: 発送済み" />
    </div>
  );
}

function LegendItem({ className, label }: { className: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className={`h-3 w-3 rounded-full ring-1 ${className}`} aria-hidden="true" />
      {label}
    </span>
  );
}

function getWorkbenchPageTitle(view: WorkbenchView) {
  if (view === "clients") {
    return "クライアントマスタ";
  }

  if (view === "products") {
    return "商品マスタ";
  }

  if (view === "deliveryDestinations") {
    return "配送先マスタ";
  }

  if (view === "stores") {
    return "店舗マスタ";
  }

  if (view === "orderFiles") {
    return "発注書一覧";
  }

  if (view === "payouts") {
    return "振り込み管理";
  }

  if (view === "sellIn") {
    return "セルイン";
  }

  if (view === "sellOut") {
    return "セルアウト 売上実績";
  }

  if (view === "sellOutFiles") {
    return "セルアウト 取込ファイル";
  }

  if (view === "history") {
    return "処理履歴";
  }

  if (view === "storeIntroductions") {
    return "導入店舗";
  }

  if (view === "billing") {
    return "請求・発注";
  }

  if (view === "returns") {
    return "返品";
  }

  return "受注管理システム";
}

function getWorkbenchPageDescription(view: WorkbenchView) {
  if (view === "clients") {
    return "クライアント名とFBP手数料率を管理します。";
  }

  if (view === "products") {
    return "新規商品がある場合必ず、商品マスタに登録するようにしてください。";
  }

  if (view === "deliveryDestinations") {
    return "新規配送先がある場合必ず、配送先マスタに登録するようにしてください。";
  }

  if (view === "stores") {
    return "セルイン集計に使う店舗名と、発注書備考欄の表記ゆれを管理します。";
  }

  if (view === "orderFiles") {
    return "取込に成功した発注書PDFだけを検索し、内容を確認できます。";
  }

  if (view === "payouts") {
    return "発送済み受注の明細と、クライアントへの振込金額を確認できます。";
  }

  if (view === "sellIn") {
    return "発注日で期間を絞り、日付・JAN・商品ごとに数量を集計します。着荷指定日では集計しません。店舗は「すべて」のとき全店舗合算、店舗名を選んだときだけその店舗に絞ります。期間内に一度でも出た商品は、発注のない日も数量0で埋めます。";
  }

  if (view === "sellOut") {
    return "小売チェーンから届くセルアウトExcelを取り込み、店舗別の売上実績を確認できます。";
  }

  if (view === "sellOutFiles") {
    return "取り込んだセルアウトExcelの履歴を確認できます。";
  }

  if (view === "history") {
    return "取込・チェック・送信・削除の各処理履歴とエラーを確認します。";
  }

  if (view === "storeIntroductions") {
    return "棚割り・導入表Excelから導入店舗数と店舗一覧を取り込み、商品ごとに確認できます。";
  }

  if (view === "billing") {
    return "問屋への請求書、メーカーへの発注書、最低手数料の差額請求の内容を月ごとに確認します。";
  }

  if (view === "returns") {
    return "問屋から届いた返品伝票を登録します。登録した返品は、請求書と発注書から差し引かれます。";
  }

  return "発注ファイルの取り込み、CSVファイルの出力、発送、未発送の管理ができます。";
}

function WorkbenchPageIntro({ view }: { view: WorkbenchView }) {
  const description = getWorkbenchPageDescription(view);

  if (view !== "orders") {
    return (
      <p className="max-w-5xl text-base leading-7 text-muted-foreground">{description}</p>
    );
  }

  return (
    <div className="max-w-5xl space-y-2 text-base leading-7 text-muted-foreground">
      <p>{description}</p>
      <details className="group text-sm leading-6">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-medium text-foreground hover:text-primary [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-4 shrink-0 transition-transform group-open:rotate-90" />
          取り込みロジック
        </summary>
        <div className="mt-3 space-y-3 border-l-2 border-border pl-4">
          <p>
            発注書PDFは画像の場合、OCRで読み取ります。配送先マスタはクライアント共通です。商品マスタだけクライアントごとに照合します。
          </p>
          <div>
            <p className="font-medium text-foreground">取り込みに必要な情報</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              <li>発注番号・発注日・着荷指定日</li>
              <li>JANコードと数量（1行以上）</li>
              <li>配送先マスタに一致する納品センター</li>
              <li>商品マスタに登録済みのJAN（クライアント別）</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-foreground">発注書の種類</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              <li>
                <span className="text-foreground">あらた</span>
                ：FAX発注票などの形式を自動判定し、あらたの配送先マスタだけを参照します。住所は
                <span className="text-foreground">住所〒</span>
                行を優先し、ご発注先の数字は郵便番号として扱いません。
              </li>
              <li>
                <span className="text-foreground">大山</span>
                ：上記以外の発注書。大山の配送先マスタを参照します。発注元の本部共通コード
                （081701）と個別センターコードが両方ある場合、081701は配送先判定から除外します。
              </li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-foreground">配送先の照合順</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5">
              <li>PDF内のセンターコード（お届け先欄を優先）</li>
              <li>センター名</li>
              <li>PDF内の郵便番号候補のうち、マスタに登録されているもの</li>
              <li>TEL</li>
            </ol>
            <p className="mt-2">
              発注書の住所はカタカナ、マスタは漢字で登録されていても問題ありません。郵便番号とTEL、または別名（OCR用カタカナ名）が一致すれば採用します。同一TELで複数センターがある場合は郵便番号で区別します。
            </p>
          </div>
        </div>
      </details>
    </div>
  );
}

const sidebarGroupViews: Record<string, WorkbenchView[]> = {
  master: ["clients", "products", "deliveryDestinations", "stores"],
  retail: ["storeIntroductions", "sellIn", "sellOut", "sellOutFiles"],
  sellOut: ["sellOut", "sellOutFiles"],
  orders: ["orderFiles", "history"],
};

function withBasePath(basePath: string, href: string) {
  if (!basePath) {
    return href;
  }

  // /demo /share は catch-all を使わず ?view= で画面切替（Vercel向けに単純化）
  if (basePath === "/demo" || basePath === "/share") {
    if (href === "/") {
      return basePath;
    }

    const view = href.replace(/^\//, "");
    return `${basePath}?view=${encodeURIComponent(view)}`;
  }

  if (href === "/") {
    return basePath;
  }

  return `${basePath}${href}`;
}

function canViewWorkbenchLink(
  view: WorkbenchView,
  permissions: AuthPermissions | null,
  isPublic: boolean,
) {
  // 請求・発注は金額とfreeeの帳票を扱うので、デモ・共有画面には出さず、権限を確認できるまで隠す。
  if (view === "billing") {
    return !isPublic && permissions !== null && canUseFeature(permissions, "billing", "view");
  }

  // 返品は実際の伝票と金額を扱うので、デモ・共有画面には出さない。
  if (view === "returns" && isPublic) {
    return false;
  }

  if (isPublic || !permissions) {
    return true;
  }

  return canUseFeature(permissions, workbenchScopeToFeature(view), "view");
}

function MasterSidebar({
  currentView,
  selectedClientId,
  basePath = "",
}: {
  currentView: WorkbenchView;
  selectedClientId: string;
  basePath?: string;
}) {
  const [permissions, setPermissions] = useState<AuthPermissions | null>(null);

  useEffect(() => {
    if (basePath) {
      return;
    }

    void getCurrentAuthUser().then((user) => {
      setPermissions(user?.permissions ?? null);
    });
  }, [basePath]);

  const navigation = [
    {
      type: "link" as const,
      href: withBasePath(basePath, "/"),
      label: "メイン画面",
      view: "orders" as const,
    },
    {
      type: "link" as const,
      href: withBasePath(basePath, "/payouts"),
      label: "振り込み管理",
      view: "payouts" as const,
    },
    {
      type: "link" as const,
      href: withBasePath(basePath, "/billing"),
      label: "請求・発注",
      view: "billing" as const,
    },
    {
      type: "link" as const,
      href: withBasePath(basePath, "/returns"),
      label: "返品",
      view: "returns" as const,
    },
    {
      type: "group" as const,
      id: "master",
      title: "マスタ",
      links: [
        {
          type: "link" as const,
          href: withBasePath(basePath, "/clients"),
          label: "クライアント",
          view: "clients" as const,
        },
        {
          type: "link" as const,
          href: withBasePath(basePath, "/products"),
          label: "商品",
          view: "products" as const,
        },
        {
          type: "link" as const,
          href: withBasePath(basePath, "/delivery-destinations"),
          label: "配送先",
          view: "deliveryDestinations" as const,
        },
        {
          type: "link" as const,
          href: withBasePath(basePath, "/stores"),
          label: "店舗",
          view: "stores" as const,
        },
      ],
    },
    {
      type: "group" as const,
      id: "retail",
      title: "小売情報",
      links: [
        {
          type: "link" as const,
          href: withBasePath(basePath, "/store-introductions"),
          label: "導入店舗",
          view: "storeIntroductions" as const,
        },
        {
          type: "link" as const,
          href: withBasePath(basePath, "/sell-in"),
          label: "セルイン",
          view: "sellIn" as const,
        },
        {
          type: "subgroup" as const,
          id: "sellOut",
          title: "セルアウト",
          links: [
            {
              href: withBasePath(basePath, "/sell-out"),
              label: "売上実績",
              view: "sellOut" as const,
            },
            {
              href: withBasePath(basePath, "/sell-out/files"),
              label: "取込ファイル",
              view: "sellOutFiles" as const,
            },
          ],
        },
      ],
    },
    {
      type: "group" as const,
      id: "orders",
      title: "発注管理",
      links: [
        {
          type: "link" as const,
          href: withBasePath(basePath, "/order-files"),
          label: "発注書一覧",
          view: "orderFiles" as const,
        },
        {
          type: "link" as const,
          href: withBasePath(basePath, "/history"),
          label: "処理履歴",
          view: "history" as const,
        },
      ],
    },
  ];

  const visibleNavigation = navigation
    .map((item) => {
      if (item.type === "link") {
        return canViewWorkbenchLink(item.view, permissions, Boolean(basePath)) ? item : null;
      }

      const links = item.links
        .map((link) => {
          if (link.type === "subgroup") {
            const children = link.links.filter((child) =>
              canViewWorkbenchLink(child.view, permissions, Boolean(basePath)),
            );
            return children.length > 0 ? { ...link, links: children } : null;
          }

          return canViewWorkbenchLink(link.view, permissions, Boolean(basePath)) ? link : null;
        })
        .filter((link): link is NonNullable<typeof link> => Boolean(link));

      return links.length > 0 ? { ...item, links } : null;
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  const groupViews = sidebarGroupViews;

  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    const initial = { master: false, retail: false, sellOut: false, orders: false };

    Object.entries(groupViews).forEach(([groupId, views]) => {
      if (views.includes(currentView)) {
        initial[groupId as keyof typeof initial] = true;
      }
    });

    return initial;
  });

  useEffect(() => {
    Object.entries(groupViews).forEach(([groupId, views]) => {
      if (views.includes(currentView)) {
        setOpenGroups((current) => ({ ...current, [groupId]: true }));
      }
    });
  }, [currentView]);

  function toggleGroup(groupId: string) {
    setOpenGroups((current) => ({
      ...current,
      [groupId]: !current[groupId],
    }));
  }

  return (
    <aside
      className={`fixed left-0 z-50 flex w-36 flex-col border-r border-sidebar-border bg-sidebar px-3 py-5 text-sidebar-foreground ${
        basePath ? "top-10 bottom-0" : "inset-y-0"
      }`}
    >
      <nav className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto text-sm font-medium">
        {visibleNavigation.map((item) => {
          if (item.type === "link") {
            return (
              <SidebarLink
                key={item.href}
                href={item.href}
                label={item.label}
                isActive={currentView === item.view}
                selectedClientId={selectedClientId}
              />
            );
          }

          const isOpen = openGroups[item.id] ?? false;
          const hasActiveChild = item.links.some((link) =>
            link.type === "subgroup"
              ? link.links.some((child) => child.view === currentView)
              : link.view === currentView,
          );

          return (
            <div key={item.id} className="flex flex-col gap-1">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggleGroup(item.id)}
                className={`flex w-full items-center justify-between rounded-md px-2 py-2 text-left transition-colors ${
                  hasActiveChild
                    ? "text-sidebar-accent-foreground"
                    : "text-sidebar-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
                }`}
              >
                <span>{item.title}</span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 transition-transform ${isOpen ? "" : "-rotate-90"}`}
                  aria-hidden="true"
                />
              </button>
              {isOpen ? (
                <div className="flex flex-col gap-1 border-l border-sidebar-border/70 pl-2">
                  {item.links.map((link) => {
                    if (link.type === "subgroup") {
                      const isSubgroupOpen = openGroups[link.id] ?? false;
                      const hasActiveSubChild = link.links.some(
                        (child) => child.view === currentView,
                      );

                      return (
                        <div key={link.id} className="flex flex-col gap-1">
                          <button
                            type="button"
                            aria-expanded={isSubgroupOpen}
                            onClick={() => toggleGroup(link.id)}
                            className={`flex w-full items-center justify-between rounded-md px-3 py-1.5 text-left transition-colors ${
                              hasActiveSubChild
                                ? "text-sidebar-accent-foreground"
                                : "text-sidebar-foreground/60 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
                            }`}
                          >
                            <span>{link.title}</span>
                            <ChevronDown
                              className={`h-4 w-4 shrink-0 transition-transform ${isSubgroupOpen ? "" : "-rotate-90"}`}
                              aria-hidden="true"
                            />
                          </button>
                          {isSubgroupOpen ? (
                            <div className="flex flex-col gap-1 border-l border-sidebar-border/50 pl-2">
                              {link.links.map((child) => (
                                <SidebarLink
                                  key={child.href}
                                  href={child.href}
                                  label={child.label}
                                  isActive={currentView === child.view}
                                  selectedClientId={selectedClientId}
                                  nested
                                />
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    }

                    return (
                      <SidebarLink
                        key={link.href}
                        href={link.href}
                        label={link.label}
                        isActive={currentView === link.view}
                        selectedClientId={selectedClientId}
                        nested
                      />
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </nav>
      {basePath ? null : <SidebarAuth />}
    </aside>
  );
}

function SidebarLink({
  href,
  label,
  isActive,
  selectedClientId,
  nested = false,
}: {
  href: string;
  label: string;
  isActive: boolean;
  selectedClientId: string;
  nested?: boolean;
}) {
  return (
    <Link
      href={buildNavHref(href, selectedClientId)}
      className={`rounded-md py-2 transition-colors ${
        nested ? "px-3" : "px-2"
      } ${
        isActive
          ? "bg-sidebar-accent text-sidebar-accent-foreground shadow-sm"
          : "text-sidebar-foreground/70 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground"
      }`}
    >
      {label}
    </Link>
  );
}

function buildNavHref(href: string, selectedClientId: string) {
  if (!selectedClientId) {
    return href;
  }

  const separator = href.includes("?") ? "&" : "?";
  return `${href}${separator}clientId=${encodeURIComponent(selectedClientId)}`;
}

function ClientSelectField({
  clients,
  selectedClientId,
  onClientChange,
}: {
  clients: Client[];
  selectedClientId: string;
  onClientChange: (clientId: string) => void;
}) {
  return (
    <Field>
      <FieldLabel>クライアント</FieldLabel>
      <Select
        items={clients.map((client) => ({
          label: client.name,
          value: client.id,
        }))}
        value={selectedClientId}
        onValueChange={(value) => onClientChange(value ?? "")}
      >
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {clients.map((client) => (
              <SelectItem key={client.id} value={client.id}>
                {client.name}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

function ClientSelectorBar({
  clients,
  selectedClientId,
  fileInputKey,
  isProcessingFile,
  isSavingImport,
  onClientChange,
  onFileChange,
}: {
  clients: Client[];
  selectedClientId: string;
  fileInputKey: number;
  isProcessingFile: boolean;
  isSavingImport: boolean;
  onClientChange: (clientId: string) => void;
  onFileChange: (file: File | null) => void;
}) {
  return (
    <Card>
      <CardContent>
        <div className="grid gap-4 lg:grid-cols-[minmax(320px,420px)_minmax(280px,1fr)]">
          <Field>
            <FieldLabel>クライアント</FieldLabel>
            <Select
              items={clients.map((client) => ({
                label: client.name,
                value: client.id,
              }))}
              value={selectedClientId}
              onValueChange={(value) => onClientChange(value ?? "")}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {clients.map((client) => (
                    <SelectItem key={client.id} value={client.id}>
                      {client.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <div className="flex flex-col gap-2">
            <FieldLabel>発注ファイル</FieldLabel>
            <FileUploadButton
              key={fileInputKey}
              accept=".pdf,application/pdf"
              description="PDFファイルのみ選択できます。"
              disabled={isSavingImport}
              fullWidth
              onFileChange={onFileChange}
            />
            {isProcessingFile || isSavingImport ? (
              <UploadStatus
                isProcessing
                message={isProcessingFile ? "読み取り中" : "保存中"}
              />
            ) : null}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function MasterPagination({
  totalItems,
  page,
  onPageChange,
}: {
  totalItems: number;
  page: number;
  onPageChange: (page: number) => void;
}) {
  const totalPages = Math.ceil(totalItems / masterPageSize);

  if (totalPages <= 1) {
    return null;
  }

  return (
    <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        disabled={page <= 0}
        onClick={() => onPageChange(Math.max(0, page - 1))}
        aria-label="前のページ"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      </Button>
      <span>
        {page + 1} / {totalPages}
      </span>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        disabled={page >= totalPages - 1}
        onClick={() => onPageChange(Math.min(totalPages - 1, page + 1))}
        aria-label="次のページ"
      >
        <ChevronRight className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

function paginateItems<T>(items: T[], page: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / masterPageSize));
  const normalizedPage = Math.min(Math.max(0, page), totalPages - 1);

  return {
    page: normalizedPage,
    items: items.slice(
      normalizedPage * masterPageSize,
      (normalizedPage + 1) * masterPageSize,
    ),
  };
}

function getOrdersForImportBatch(batch: ImportBatch, orders: Order[]) {
  return orders.filter((order) => {
    if (batch.fileStoragePath && order.sourceFilePath) {
      return order.sourceFilePath === batch.fileStoragePath;
    }

    return Boolean(batch.fileName && order.sourceFile === batch.fileName);
  });
}

function dedupeImportBatchesForDisplay(batches: ImportBatch[], orders: Order[]) {
  const map = new Map<string, ImportBatch>();

  [...batches]
    .sort((left, right) => right.importedAt.localeCompare(left.importedAt))
    .forEach((batch) => {
      const key = getImportBatchDedupeKey(batch, orders);

      if (!map.has(key)) {
        map.set(key, batch);
      }
    });

  return Array.from(map.values()).sort((left, right) =>
    right.importedAt.localeCompare(left.importedAt),
  );
}

function getImportBatchDedupeKey(batch: ImportBatch, _orders: Order[]) {
  const fileName = batch.fileName.trim().toLowerCase();

  if (fileName) {
    return `file:${fileName}`;
  }

  return `batch:${batch.id}`;
}

function Panel({
  title,
  titleSize = "default",
  action,
  className,
  contentClassName,
  children,
}: {
  title?: string;
  titleSize?: "default" | "lg";
  action?: React.ReactNode;
  className?: string;
  contentClassName?: string;
  children: React.ReactNode;
}) {
  const titleClassName =
    titleSize === "lg" ? "text-2xl leading-tight" : "text-xl leading-tight";

  return (
    <Card className={className}>
      {title || action ? (
        <CardHeader>
          {title ? (
            <CardTitle className={titleClassName}>
              {title}
            </CardTitle>
          ) : null}
          {action ? <CardAction>{action}</CardAction> : null}
        </CardHeader>
      ) : null}
      <CardContent
        className={`flex flex-col gap-4${contentClassName ? ` ${contentClassName}` : ""}`}
      >
        {children}
      </CardContent>
    </Card>
  );
}

function ProductRegistrationForm({
  form,
  clientId,
  isSaving,
  notice,
  onChange,
  onImageNotice,
  onSubmit,
}: {
  form: ProductForm;
  clientId: string;
  isSaving: boolean;
  notice: string;
  onChange: (form: ProductForm) => void;
  onImageNotice?: (message: string) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
}) {
  async function handleImageUpload(file: File | null) {
    if (!file) {
      return;
    }

    if (!clientId) {
      onImageNotice?.("登録先クライアントを選択してから画像をアップロードしてください。");
      return;
    }

    const formData = new FormData();
    formData.set("clientId", clientId);
    if (form.jan.trim()) {
      formData.set("jan", form.jan.trim());
    }
    formData.set("file", file);

    const uploadResult = await uploadProductImage(formData);

    if (!uploadResult.ok) {
      onImageNotice?.(uploadResult.message);
      return;
    }

    onChange({
      ...form,
      productImagePath: uploadResult.path,
      productImageUrl: uploadResult.url ?? "",
    });
    onImageNotice?.(uploadResult.message);
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5">
      <section className="rounded-lg border bg-muted/20 p-4">
        <h3 className="mb-3 text-sm font-medium">商品画像</h3>
        <ProductImageField
          imageUrl={form.productImageUrl}
          disabled={isSaving || !clientId}
          onFileChange={handleImageUpload}
          onClear={() => onChange({ ...form, productImagePath: "", productImageUrl: "" })}
        />
      </section>
      {productFormSections.map((section) => (
        <section key={section.title} className="rounded-lg border bg-muted/20 p-4">
          <h3 className="mb-3 text-sm font-medium">{section.title}</h3>
          <div className="grid gap-3">
            {section.fields.map((field) => {
              if (field.key === "unitVolumeUnit") {
                return null;
              }

              return (
                <ProductFormFieldRow
                  key={String(field.key)}
                  field={field}
                  value={
                    field.key === "payoutRate"
                      ? formatComputedPayoutRateInput(
                          Number(form.wholesalePrice),
                          form.retailPrice.trim() ? Number(form.retailPrice) : null,
                        )
                      : form[field.key]
                  }
                  unitValue={field.input === "volumeUnit" ? form.unitVolumeUnit : undefined}
                  onChange={(value) => onChange({ ...form, [field.key]: value })}
                  onUnitChange={
                    field.input === "volumeUnit"
                      ? (unitValue) => onChange({ ...form, unitVolumeUnit: unitValue })
                      : undefined
                  }
                />
              );
            })}
          </div>
        </section>
      ))}
      {notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
      <Button type="submit" disabled={isSaving}>
        {isSaving ? "登録中..." : "商品を登録"}
      </Button>
    </form>
  );
}

function ProductFormFieldRow({
  field,
  value,
  unitValue,
  onChange,
  onUnitChange,
}: {
  field: ProductFormField;
  value: string;
  unitValue?: string;
  onChange: (value: string) => void;
  onUnitChange?: (value: string) => void;
}) {
  if (field.input === "computed" || field.key === "payoutRate") {
    return (
      <div className="grid min-w-0 gap-2 rounded-md bg-background p-3">
        <FieldLabel>{field.label}</FieldLabel>
        <p className="rounded-md bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          {field.description || "説明なし"}
        </p>
        <p className="rounded-md border border-input bg-muted/20 px-3 py-2 text-sm text-muted-foreground">
          {value ? `${value}%` : "仕切価格と定価を入力すると自動算出されます"}
        </p>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-2 rounded-md bg-background p-3">
      <FieldLabel>
        <span className="inline-flex items-center gap-2">
          {field.label}
          {field.required ? <RequiredMark /> : null}
        </span>
      </FieldLabel>
      <p className="rounded-md bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
        {field.description || "説明なし"}
      </p>
      {field.input === "taxRate" ? (
        <TaxRateSelect value={value} onChange={onChange} />
      ) : field.input === "volumeUnit" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={value}
            type="number"
            inputMode="decimal"
            className="w-[160px]"
            onChange={(event) => onChange(event.target.value)}
          />
          <UnitVolumeUnitSelect value={unitValue ?? ""} onChange={(nextValue) => onUnitChange?.(nextValue)} />
        </div>
      ) : field.input === "textarea" ? (
        <textarea
          value={value}
          required={field.required}
          rows={4}
          className="min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          value={value}
          required={field.required}
          className="min-w-0 max-w-full"
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  );
}

function ProductMasterTableCell({
  field,
  value,
  imageUrl = "",
  unitValue = "",
  clientId = "",
  jan = "",
  isEditing = false,
  onChange,
  onUnitChange,
  onImageChange,
  onImageUpload,
  onImagePersist,
  onImageClear,
  onImageNotice,
}: {
  field: ProductFormField;
  value: string;
  imageUrl?: string;
  unitValue?: string;
  clientId?: string;
  jan?: string;
  isEditing?: boolean;
  onChange?: (value: string) => void;
  onUnitChange?: (value: string) => void;
  onImageChange?: (path: string, url: string) => void;
  onImageUpload?: (file: File | null) => void | Promise<void>;
  onImagePersist?: (path: string, url: string) => void | Promise<void>;
  onImageClear?: () => void | Promise<void>;
  onImageNotice?: (message: string) => void;
}) {
  if (field.input === "image") {
    return (
      <TableCell className="w-[88px] min-w-[88px] align-middle py-2.5">
        <ProductImageField
          imageUrl={imageUrl}
          compact
          disabled={!clientId}
          onFileChange={async (file) => {
            if (!file || !clientId) {
              if (!clientId) {
                onImageNotice?.("クライアント情報がないため画像をアップロードできません。");
              }
              return;
            }

            if (onImageUpload) {
              await onImageUpload(file);
              return;
            }

            const formData = new FormData();
            formData.set("clientId", clientId);
            if (jan.trim()) {
              formData.set("jan", jan.trim());
            }
            formData.set("file", file);
            const uploadResult = await uploadProductImage(formData);

            if (!uploadResult.ok) {
              onImageNotice?.(uploadResult.message);
              return;
            }

            if (isEditing) {
              onImageChange?.(uploadResult.path, uploadResult.url ?? "");
              onImageNotice?.(uploadResult.message);
              return;
            }

            await onImagePersist?.(uploadResult.path, uploadResult.url ?? "");
            onImageNotice?.(uploadResult.message);
          }}
          onClear={
            onImageClear
              ? () => {
                  if (isEditing) {
                    onImageChange?.("", "");
                    return;
                  }

                  void onImageClear();
                }
              : () => onImageChange?.("", "")
          }
        />
      </TableCell>
    );
  }

  if (field.key === "payoutRate") {
    return (
      <TableCell className="text-muted-foreground">
        {value ? `${value}%` : "-"}
      </TableCell>
    );
  }

  if (field.input === "volumeUnit" && isEditing) {
    return (
      <TableCell>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={value}
            type="number"
            inputMode="decimal"
            className="w-[100px]"
            onChange={(event) => onChange?.(event.target.value)}
          />
          <UnitVolumeUnitSelect
            value={unitValue}
            triggerClassName="w-[80px]"
            onChange={(nextValue) => onUnitChange?.(nextValue)}
          />
        </div>
      </TableCell>
    );
  }

  if (!isEditing) {
    return (
      <TableCell className="h-12 max-w-[220px] align-middle">
        <CopyableTableValue
          value={value}
          className={field.key === "jan" ? "font-mono text-xs" : ""}
        />
      </TableCell>
    );
  }

  if (field.input === "taxRate") {
    return (
      <TableCell>
        <TaxRateSelect
          value={value}
          triggerClassName="w-[96px]"
          onChange={(nextValue) => onChange?.(nextValue)}
        />
      </TableCell>
    );
  }

  if (field.input === "textarea") {
    return (
      <TableCell>
        <textarea
          value={value}
          rows={3}
          className="min-w-[240px] rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onChange={(event) => onChange?.(event.target.value)}
        />
      </TableCell>
    );
  }

  return (
    <TableCell>
      <Input
        value={value}
        className={
          field.key === "name" || field.key === "formalProductName"
            ? "min-w-[240px]"
            : field.key === "jan"
              ? "w-[180px] font-mono text-xs"
              : "w-[150px]"
        }
        onChange={(event) => onChange?.(event.target.value)}
      />
    </TableCell>
  );
}

function ProductImagePreview({
  imageUrl,
  compact = false,
}: {
  imageUrl?: string;
  compact?: boolean;
}) {
  const frameClass = compact ? "h-[72px] w-[72px]" : "h-24 w-24";
  const buttonClass = compact
    ? "h-6 px-2 text-[10px] leading-none"
    : "h-7 px-2.5 text-xs leading-none";

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden rounded-md border border-dashed bg-muted/30 ${frameClass}`}
    >
      {imageUrl ? (
        <img src={imageUrl} alt="商品画像" className="h-full w-full bg-white object-contain" />
      ) : null}
      {imageUrl ? (
        <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
          <span
            className={`inline-flex items-center justify-center rounded-md border border-input bg-background font-medium shadow-xs ${buttonClass}`}
          >
            変更
          </span>
        </div>
      ) : (
        <span
          className={`inline-flex items-center justify-center rounded-md border border-input bg-background font-medium text-foreground shadow-xs ${buttonClass}`}
        >
          選択
        </span>
      )}
    </div>
  );
}

function ProductImageField({
  imageUrl,
  compact = false,
  disabled = false,
  onFileChange,
  onClear,
}: {
  imageUrl?: string;
  compact?: boolean;
  disabled?: boolean;
  onFileChange: (file: File | null) => void | Promise<void>;
  onClear?: () => void;
}) {
  const inputId = useId();
  const openFilePicker = () => {
    if (!disabled) {
      document.getElementById(inputId)?.click();
    }
  };

  return (
    <div className={`relative inline-block ${compact ? "py-1.5" : ""}`}>
      <label
        htmlFor={disabled ? undefined : inputId}
        className={`group inline-block ${disabled ? "" : "cursor-pointer"}`}
      >
        <ProductImagePreview imageUrl={imageUrl} compact={compact} />
      </label>
      {!compact ? (
        <div className="mt-2">
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={openFilePicker}>
            画像を選択
          </Button>
        </div>
      ) : null}
      {imageUrl && onClear && !disabled ? (
        <button
          type="button"
          className="absolute -right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full border bg-background text-[10px] leading-none text-muted-foreground shadow-sm hover:text-foreground"
          aria-label="画像を削除"
          onClick={(event) => {
            event.preventDefault();
            onClear();
          }}
        >
          ×
        </button>
      ) : null}
      <input
        id={inputId}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif"
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          void onFileChange(event.target.files?.[0] ?? null);
          event.target.value = "";
        }}
      />
    </div>
  );
}

function getUnitVolumeUnitSelectItems(currentValue: string) {
  const normalizedValue = normalizeUnitVolumeUnit(currentValue);
  const options = [...unitVolumeUnitOptions];

  if (normalizedValue && !options.some((option) => option.value === normalizedValue)) {
    options.push({ label: normalizedValue, value: normalizedValue });
  }

  return [{ label: "単位", value: "" }, ...options];
}

function UnitVolumeUnitSelect({
  value,
  triggerClassName = "w-[88px]",
  onChange,
}: {
  value: string;
  triggerClassName?: string;
  onChange: (value: string) => void;
}) {
  const selectItems = getUnitVolumeUnitSelectItems(value);

  return (
    <Select
      items={selectItems}
      value={normalizeUnitVolumeUnit(value)}
      onValueChange={(nextValue) => onChange(nextValue ?? "")}
    >
      <SelectTrigger className={triggerClassName}>
        <SelectValue placeholder="単位" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {selectItems.map((option) => (
            <SelectItem key={option.value || "__empty__"} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

function normalizeUnitVolumeUnit(unit: string | number | null | undefined) {
  if (unit === null || unit === undefined || unit === "") {
    return "";
  }

  const trimmed = String(unit).trim();
  if (trimmed === "ml") {
    return "mL";
  }

  return trimmed;
}

function getResolvedUnitVolumeUnit(product: Pick<Product, "unitVolumeUnit">) {
  return normalizeUnitVolumeUnit(product.unitVolumeUnit);
}

function formatUnitVolumeDisplay(
  value: string | number | null | undefined,
  unit?: string | number | null,
) {
  if (value === null || value === undefined || value === "") {
    return "";
  }

  const normalizedUnit = normalizeUnitVolumeUnit(
    unit === null || unit === undefined ? "" : String(unit),
  );
  return normalizedUnit ? `${value} ${normalizedUnit}` : String(value);
}

function CopyableTableValue({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const displayValue = value || "未設定";
  const canCopy = Boolean(value);

  async function copyValue() {
    if (!canCopy) {
      return;
    }

    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      window.prompt("コピーしてください", value);
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-1">
      <span
        className={`block min-w-0 flex-1 truncate ${className}`}
        title={displayValue}
      >
        {displayValue}
      </span>
      {canCopy ? (
        <button
          type="button"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={copyValue}
          aria-label={`${displayValue} をコピー`}
          title="コピー"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      ) : null}
    </div>
  );
}

function DeliveryDestinationRegistrationForm({
  form,
  isSaving,
  notice,
  wholesalerOptions,
  onChange,
  onAddWholesaler,
  onSubmit,
}: {
  form: DeliveryDestinationForm;
  isSaving: boolean;
  notice: string;
  wholesalerOptions: string[];
  onChange: (form: DeliveryDestinationForm) => void;
  onAddWholesaler: (name: string) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form onSubmit={onSubmit}>
      <FieldGroup>
        <TextInput
          label="配送先コード"
          value={form.code}
          required
          onChange={(code) => onChange({ ...form, code })}
        />
        <Field>
          <FieldLabel>
            <span className="inline-flex items-center gap-2">
              問屋名
              <RequiredMark />
            </span>
          </FieldLabel>
          <WholesalerSelect
            value={form.wholesalerName}
            options={wholesalerOptions}
            allowCreate
            onChange={(wholesalerName) => onChange({ ...form, wholesalerName })}
            onAdd={(wholesalerName) => {
              onAddWholesaler(wholesalerName);
              onChange({ ...form, wholesalerName });
            }}
          />
        </Field>
        <TextInput
          label="配送先名"
          value={form.name}
          required
          onChange={(name) => onChange({ ...form, name })}
        />
        <TextInput
          label="郵便番号"
          value={form.postalCode}
          required
          onChange={(postalCode) => onChange({ ...form, postalCode })}
        />
        <TextInput
          label="住所1"
          value={form.address1}
          required
          onChange={(address1) => onChange({ ...form, address1 })}
        />
        <TextInput
          label="住所2"
          value={form.address2}
          onChange={(address2) => onChange({ ...form, address2 })}
        />
        <TextInput
          label="住所3"
          value={form.address3}
          onChange={(address3) => onChange({ ...form, address3 })}
        />
        <TextInput
          label="TEL"
          value={form.tel}
          required
          onChange={(tel) => onChange({ ...form, tel })}
        />
        <TextInput
          label="別名・OCR候補"
          value={form.aliases}
          onChange={(aliases) => onChange({ ...form, aliases })}
        />
        {notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
        <Button type="submit" disabled={isSaving}>
          {isSaving ? "登録中..." : "配送先を登録"}
        </Button>
      </FieldGroup>
    </form>
  );
}

function TextInput({
  label,
  value,
  required = false,
  description,
  onChange,
}: {
  label: string;
  value: string;
  required?: boolean;
  description?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel>
        <span className="inline-flex items-center gap-2">
          {label}
          {required ? <RequiredMark /> : null}
        </span>
      </FieldLabel>
      <Input
        value={value}
        required={required}
        onChange={(event) => onChange(event.target.value)}
      />
      {description ? (
        <p className="text-xs text-muted-foreground">{description}</p>
      ) : null}
    </Field>
  );
}

function TaxRateSelect({
  value,
  triggerClassName = "w-full",
  onChange,
}: {
  value: string;
  triggerClassName?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      items={taxRateOptions}
      value={value}
      onValueChange={(nextValue) => onChange(nextValue ?? "0.1")}
    >
      <SelectTrigger className={triggerClassName}>
        <SelectValue placeholder="税率を選択" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {taxRateOptions.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

function RequiredMark() {
  return (
    <span className="rounded-full border border-red-100 bg-red-50 px-2 py-0.5 text-[11px] font-medium leading-none text-red-500">
      必須
    </span>
  );
}

function WholesalerSelect({
  value,
  options,
  allowCreate = false,
  onChange,
  onAdd,
}: {
  value: string;
  options: string[];
  allowCreate?: boolean;
  onChange: (value: string) => void;
  onAdd?: (value: string) => void;
}) {
  const [newWholesalerName, setNewWholesalerName] = useState("");
  const selectOptions = Array.from(
    new Set([value, ...options].map((name) => name.trim()).filter(Boolean)),
  );

  function addNewWholesaler() {
    const normalizedName = newWholesalerName.trim();

    if (!normalizedName) {
      return;
    }

    onAdd?.(normalizedName);
    onChange(normalizedName);
    setNewWholesalerName("");
  }

  return (
    <Select
      items={selectOptions.map((name) => ({ label: name, value: name }))}
      value={value}
      onValueChange={(nextValue) => onChange(nextValue ?? "")}
    >
      <SelectTrigger className="w-full">
        <SelectValue placeholder="問屋名を選択" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {selectOptions.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </SelectGroup>
        {allowCreate ? (
          <>
            <SelectSeparator />
            <div
              className="flex gap-2 p-1"
              onKeyDown={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <Input
                value={newWholesalerName}
                placeholder="新しい問屋名"
                onChange={(event) => setNewWholesalerName(event.target.value)}
              />
              <Button type="button" variant="outline" onClick={addNewWholesaler}>
                追加
              </Button>
            </div>
          </>
        ) : null}
      </SelectContent>
    </Select>
  );
}

function SearchInput({
  value,
  placeholder,
  onChange,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        value={value}
        placeholder={placeholder}
        className="pl-8"
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/** "2026-12" → "2026年12月"。 */
function formatMonthJa(month: string) {
  return `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
}

function createClientMasterDraft(client: Client): ClientMasterDraft {
  return {
    id: client.id,
    name: client.name,
    fbpFeeRate: formatRatePercentInput(client.fbpFeeRate),
    contractEndMonth: client.contractEndMonth ?? "",
  };
}

function createStoreMasterDraft(store: Store): StoreMasterDraft {
  return {
    id: store.id,
    name: store.name,
    aliases: store.aliases.join("\n"),
  };
}

function parseAliasText(value: string) {
  return Array.from(
    new Set(
      value
        .split(/[\n,、]/)
        .map((alias) => alias.trim())
        .filter(Boolean),
    ),
  );
}

function hasStoreChanged(current: Store, next: Store) {
  return (
    current.name !== next.name ||
    current.aliases.slice().sort().join("\n") !== next.aliases.slice().sort().join("\n")
  );
}

function createProductMasterDraft(product: Product): ProductMasterDraft {
  return {
    originalJan: product.jan,
    originalClientId: product.clientId,
    jan: product.jan,
    internalSku: product.internalSku,
    cooolaCode: product.cooolaCode,
    name: product.name,
    wholesalePrice: String(product.wholesalePrice),
    taxRate: String(product.taxRate),
    retailPrice: product.retailPrice === null ? "" : String(product.retailPrice),
    payoutRate: formatComputedPayoutRateInput(product.wholesalePrice, product.retailPrice),
    memo: product.memo,
    productImagePath: product.productImagePath ?? "",
    productImageUrl: product.productImageUrl ?? "",
    ...productMasterExtraToForm(product),
    unitVolumeUnit: getResolvedUnitVolumeUnit(product),
  };
}

function getProductMasterDisplayValue(product: Product, key: ProductFormFieldKey) {
  if (key === "productImagePath") {
    return product.productImagePath ?? "";
  }

  if (key === "unitVolumeL") {
    return formatUnitVolumeDisplay(product.unitVolumeL, getResolvedUnitVolumeUnit(product));
  }

  if (key === "wholesalePrice") {
    return `${product.wholesalePrice.toLocaleString()}円`;
  }

  if (key === "taxRate") {
    return formatTaxRate(product.taxRate);
  }

  if (key === "retailPrice") {
    return formatNullableCurrency(product.retailPrice);
  }

  if (key === "payoutRate") {
    return formatNullableRate(resolveProductPayoutRate(product));
  }

  const value = product[key];

  if (value === null || value === undefined || value === "") {
    return "";
  }

  return String(value);
}

function buildProductMasterExportRows(products: Product[]) {
  const categoryRow: string[] = [];
  const headerRow = productMasterListFields.map((field) => field.label);
  const descriptionRow = productMasterListFields.map((field) => field.description ?? "");

  productFormSections.forEach((section) => {
    section.fields.forEach((_, index) => {
      categoryRow.push(index === 0 ? section.title : "");
    });
  });

  return [
    ["商品マスタ"],
    categoryRow,
    headerRow,
    descriptionRow,
    ...products.map((product) =>
      productMasterListFields.map((field) => getProductMasterExportValue(product, field.key)),
    ),
  ];
}

function styleProductMasterWorksheet(worksheet: XLSXStyle.WorkSheet) {
  const range = XLSXStyle.utils.decode_range(worksheet["!ref"] ?? "A1:A1");
  const lastColumn = XLSXStyle.utils.encode_col(range.e.c);
  const sectionRanges = getProductMasterExportSectionRanges();

  worksheet["!merges"] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: range.e.c } },
    ...sectionRanges.map((sectionRange) => ({
      s: { r: 1, c: sectionRange.start },
      e: { r: 1, c: sectionRange.end },
    })),
  ];
  worksheet["!autofilter"] = { ref: `A3:${lastColumn}${range.e.r + 1}` };
  worksheet["!freeze"] = { xSplit: 0, ySplit: 3 };
  worksheet["!rows"] = [
    { hpt: 28 },
    { hpt: 22 },
    { hpt: 24 },
    { hpt: 42 },
    ...Array(Math.max(0, range.e.r - 3)).fill({ hpt: 22 }),
  ];

  for (let row = range.s.r; row <= range.e.r; row += 1) {
    for (let column = range.s.c; column <= range.e.c; column += 1) {
      const cellAddress = XLSXStyle.utils.encode_cell({ r: row, c: column });
      const cell = worksheet[cellAddress] ?? { t: "s", v: "" };
      const sectionColor = getProductMasterExportSectionColor(column);
      worksheet[cellAddress] = cell;

      cell.s = {
        alignment: {
          vertical: "center",
          wrapText: row === 3,
        },
        border: {
          top: { style: "thin", color: { rgb: "D9E2F3" } },
          bottom: { style: "thin", color: { rgb: "D9E2F3" } },
          left: { style: "thin", color: { rgb: "D9E2F3" } },
          right: { style: "thin", color: { rgb: "D9E2F3" } },
        },
        fill: row >= 4 ? { patternType: "solid", fgColor: { rgb: sectionColor.data } } : undefined,
      };

      if (row === 0) {
        cell.s = {
          ...cell.s,
          font: { bold: true, color: { rgb: "FFFFFF" }, sz: 16 },
          fill: { patternType: "solid", fgColor: { rgb: "1F4E78" } },
          alignment: { horizontal: "left", vertical: "center" },
        };
      } else if (row === 1) {
        cell.s = {
          ...cell.s,
          font: { bold: true, color: { rgb: "FFFFFF" } },
          fill: { patternType: "solid", fgColor: { rgb: sectionColor.dark } },
          alignment: { horizontal: "center", vertical: "center" },
        };
      } else if (row === 2) {
        cell.s = {
          ...cell.s,
          font: { bold: true, color: { rgb: "FFFFFF" } },
          fill: { patternType: "solid", fgColor: { rgb: sectionColor.medium } },
          alignment: { horizontal: "center", vertical: "center", wrapText: true },
        };
      } else if (row === 3) {
        cell.s = {
          ...cell.s,
          font: { color: { rgb: "666666" }, sz: 10 },
          fill: { patternType: "solid", fgColor: { rgb: sectionColor.light } },
          alignment: { vertical: "top", wrapText: true },
        };
      }
    }
  }
}

function getProductMasterExportSectionRanges() {
  let start = 0;

  return productFormSections.map((section) => {
    const end = start + section.fields.length - 1;
    const sectionRange = { start, end };
    start = end + 1;
    return sectionRange;
  });
}

function getProductMasterExportSectionColor(column: number) {
  const sectionRanges = getProductMasterExportSectionRanges();
  const sectionIndex = Math.max(
    0,
    sectionRanges.findIndex((sectionRange) => column >= sectionRange.start && column <= sectionRange.end),
  );
  const colors = [
    { dark: "1F4E78", medium: "5B9BD5", light: "DDEBF7", data: "F8FBFE" },
    { dark: "548235", medium: "70AD47", light: "E2F0D9", data: "FAFCF7" },
    { dark: "9E480E", medium: "ED7D31", light: "FCE4D6", data: "FFFAF6" },
    { dark: "7030A0", medium: "A64DFF", light: "EADCF8", data: "FCF8FF" },
  ];

  return colors[sectionIndex] ?? colors[0];
}

function getProductMasterExportValue(product: Product, key: ProductFormFieldKey) {
  if (key === "wholesalePrice") {
    return product.wholesalePrice;
  }

  if (key === "taxRate") {
    return formatTaxRate(product.taxRate);
  }

  if (key === "retailPrice") {
    return product.retailPrice ?? "";
  }

  if (key === "payoutRate") {
    return formatComputedPayoutRateInput(product.wholesalePrice, product.retailPrice);
  }

  const value = product[key];
  return value === null || value === undefined ? "" : value;
}

function buildProductMasterExportFileName({
  clientName,
  search,
}: {
  clientName: string;
  search: string;
}) {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const suffix = [clientName, search.trim()]
    .map((value) => value.replace(/[\\/:*?"<>|]/g, "").trim())
    .filter(Boolean)
    .join("_");

  return `商品マスタ_${suffix || "全件"}_${date}.xlsx`;
}

function getDeliveryWholesalerName(destination: Pick<DeliveryDestination, "wholesalerName" | "name" | "aliases" | "code">) {
  if (destination.wholesalerName) {
    return destination.wholesalerName;
  }

  const text = [destination.code, destination.name, ...destination.aliases].join(" ");

  if (/大山|オオヤマ|ｵｵﾔﾏ/i.test(text)) {
    return "大山";
  }

  return "";
}

function normalizeProductDraft(draft: ProductMasterDraft, clientId: string) {
  return {
    product: {
      jan: normalizeJanCell(draft.jan),
      clientId,
      internalSku: draft.internalSku.trim(),
      cooolaCode: draft.cooolaCode.trim(),
      name: draft.name.trim(),
      wholesalePrice: Number(draft.wholesalePrice.trim()),
      taxRate: Number(draft.taxRate.trim()),
      retailPrice: draft.retailPrice.trim() ? Number(draft.retailPrice.trim()) : null,
      payoutRate: calculatePayoutRateFromPrices(
        Number(draft.wholesalePrice.trim()),
        draft.retailPrice.trim() ? Number(draft.retailPrice.trim()) : null,
      ),
      memo: draft.memo.trim(),
      productImagePath: draft.productImagePath.trim() || undefined,
      productImageUrl: draft.productImageUrl.trim() || undefined,
      ...normalizeProductMasterExtraForm(draft),
    },
  };
}

function buildProductKey(clientId: string, jan: string) {
  return `${clientId}:${jan}`;
}

function getClientName(clientId: string, clients: Client[]) {
  return clients.find((client) => client.id === clientId)?.name ?? "不明なクライアント";
}

function hasProductChanged(current: Product, next: Product) {
  return (
    current.jan !== next.jan ||
    (current.productImagePath ?? "") !== (next.productImagePath ?? "") ||
    current.name !== next.name ||
    current.internalSku !== next.internalSku ||
    current.cooolaCode !== next.cooolaCode ||
    current.wholesalePrice !== next.wholesalePrice ||
    current.taxRate !== next.taxRate ||
    current.retailPrice !== next.retailPrice ||
    current.payoutRate !== next.payoutRate ||
    current.memo !== next.memo ||
    productMasterExtraFields.some((field) => current[field.key] !== next[field.key])
  );
}

function createDeliveryDestinationMasterDraft(
  destination: DeliveryDestination,
): DeliveryDestinationMasterDraft {
  return {
    originalCode: destination.code,
    originalWholesalerName: getDeliveryWholesalerName(destination),
    code: destination.code,
    wholesalerName: getDeliveryWholesalerName(destination),
    name: destination.name,
    postalCode: destination.postalCode,
    address1: destination.address1,
    address2: destination.address2,
    address3: destination.address3,
    tel: destination.tel,
    aliases: destination.aliases.join("\n"),
  };
}

function normalizeDeliveryDestinationDraft(
  draft: DeliveryDestinationMasterDraft,
): DeliveryDestination {
  const aliases = draft.aliases
    .split(/[\n,、]/)
    .map((alias) => alias.trim())
    .filter(Boolean);

  return {
    code: draft.originalCode.trim(),
    wholesalerName: draft.wholesalerName.trim(),
    name: draft.name.trim(),
    postalCode: draft.postalCode.trim(),
    address1: draft.address1.trim(),
    address2: draft.address2.trim(),
    address3: draft.address3.trim(),
    tel: draft.tel.trim(),
    aliases: Array.from(new Set([draft.name.trim(), ...aliases].filter(Boolean))),
  };
}

function hasDeliveryDestinationChanged(
  current: DeliveryDestination,
  next: DeliveryDestination,
) {
  return (
    current.name !== next.name ||
    getDeliveryWholesalerName(current) !== getDeliveryWholesalerName(next) ||
    current.postalCode !== next.postalCode ||
    current.address1 !== next.address1 ||
    current.address2 !== next.address2 ||
    current.address3 !== next.address3 ||
    current.tel !== next.tel ||
    normalizeAliasesForComparison(current.name, current.aliases) !==
      normalizeAliasesForComparison(next.name, next.aliases)
  );
}

function normalizeAliasesForComparison(name: string, aliases: string[]) {
  return Array.from(new Set([name, ...aliases].map((alias) => alias.trim()).filter(Boolean)))
    .sort()
    .join("\n");
}

function isDeliveryDestinationMasterDraft(
  destination: DeliveryDestination | DeliveryDestinationMasterDraft,
): destination is DeliveryDestinationMasterDraft {
  return "originalCode" in destination;
}

function getDeliveryDestinationRowKey(
  destination: DeliveryDestination | DeliveryDestinationMasterDraft,
) {
  if (isDeliveryDestinationMasterDraft(destination)) {
    return `${destination.originalWholesalerName}-${destination.originalCode}`;
  }

  return getDeliveryDestinationStorageKey(destination);
}

function getDeliveryDestinationWholesalerValue(
  destination: DeliveryDestination | DeliveryDestinationMasterDraft,
) {
  if (isDeliveryDestinationMasterDraft(destination)) {
    return destination.wholesalerName;
  }

  return getDeliveryWholesalerName(destination);
}

function getDeliveryDestinationAliasesValue(
  destination: DeliveryDestination | DeliveryDestinationMasterDraft,
) {
  if (isDeliveryDestinationMasterDraft(destination)) {
    return destination.aliases;
  }

  return destination.aliases.slice(0, 2).join(" / ");
}

function getSupplierMapping(mappingKey: string) {
  const baseMappingKey = mappingKey.split(":")[0];

  return (
    supplierMappings[mappingKey] ??
    supplierMappings[baseMappingKey] ??
    supplierMappings[defaultSupplierMappingKey]
  );
}

function compareOrdersForWorkbench(a: Order, b: Order) {
  const colorRankCompare = getOrderColorSortRank(a) - getOrderColorSortRank(b);

  if (colorRankCompare !== 0) {
    return colorRankCompare;
  }

  const dateCompare = getSortableDateValue(b.arrivalDueDate).localeCompare(
    getSortableDateValue(a.arrivalDueDate),
  );

  if (dateCompare !== 0) {
    return dateCompare;
  }

  return b.orderNo.localeCompare(a.orderNo, "ja");
}

function getOrderColorSortRank(order: Order) {
  if (order.status === "imported") {
    return 0;
  }

  if (order.status === "confirmed") {
    return 1;
  }

  return 2;
}

function getSortableDateValue(value: string) {
  return value || "9999-12-31";
}

function buildSellInRows({
  orders,
  products,
  stores,
  startDate,
  endDate,
  storeFilter,
  search,
}: {
  orders: Order[];
  products: Product[];
  stores: Store[];
  startDate: string;
  endDate: string;
  storeFilter: string;
  search: string;
}): SellInRow[] {
  const days = buildDateRange(startDate, endDate);
  const normalizedSearch = search.trim().toLowerCase();
  const productsByKey = new Map(products.map((product) => [`${product.clientId}:${product.jan}`, product]));
  const shouldGroupByStore = storeFilter !== "all";
  const actualRows = orders
    .flatMap((order) =>
      order.lines.map((line) => {
        const date = normalizeDateValue(order.orderDate);
        const product = productsByKey.get(`${order.clientId}:${line.jan}`);
        const storeName = getOrderStoreName(order, stores);
        const hasIssue = !product || product.retailPrice === null;
        const wholesaleAmount = product ? Math.floor(product.wholesalePrice * line.qty) : null;
        const retailAmount = product?.retailPrice === null || !product
          ? null
          : Math.floor(product.retailPrice * line.qty);

        return {
          orderId: order.id,
          date,
          storeName,
          jan: line.jan,
          productName: product?.name ?? "未登録",
          qty: line.qty,
          wholesaleAmount,
          retailAmount,
          hasIssue,
        };
      }),
    )
    .filter((row) => row.date && days.includes(row.date))
    .filter((row) => !shouldGroupByStore || row.storeName === storeFilter)
    .map((row) => (shouldGroupByStore ? row : { ...row, storeName: "全店舗" }));

  const actualRowsByKey = new Map<string, { row: SellInRow; orderIds: Set<string> }>();
  actualRows.forEach((row) => {
    const { orderId, ...rest } = row;
    const key = buildSellInKey(rest.date, rest.storeName, rest.jan);
    const current = actualRowsByKey.get(key);

    if (!current) {
      actualRowsByKey.set(key, {
        row: {
          ...rest,
          orderCount: 1,
        },
        orderIds: new Set([orderId]),
      });
      return;
    }

    current.orderIds.add(orderId);
    actualRowsByKey.set(key, {
      row: {
        ...current.row,
        qty: current.row.qty + rest.qty,
        wholesaleAmount: addNullableAmounts(current.row.wholesaleAmount, rest.wholesaleAmount),
        retailAmount: addNullableAmounts(current.row.retailAmount, rest.retailAmount),
        hasIssue: current.row.hasIssue || rest.hasIssue,
        orderCount: current.orderIds.size,
      },
      orderIds: current.orderIds,
    });
  });

  const activeCombos = new Map<
    string,
    Omit<SellInRow, "date" | "qty" | "wholesaleAmount" | "retailAmount" | "orderCount">
  >();
  actualRows.forEach((row) => {
    activeCombos.set(buildSellInComboKey(row.storeName, row.jan), {
      storeName: row.storeName,
      jan: row.jan,
      productName: row.productName,
      hasIssue: row.hasIssue,
    });
  });

  return days
    .flatMap((date) =>
      Array.from(activeCombos.values()).map((combo) => {
        const actual = actualRowsByKey.get(buildSellInKey(date, combo.storeName, combo.jan));

        if (actual) {
          return {
            ...actual.row,
            orderCount: actual.orderIds.size,
          };
        }

        const product = products.find((candidate) => candidate.jan === combo.jan);
        return {
          date,
          storeName: combo.storeName,
          jan: combo.jan,
          productName: combo.productName,
          orderCount: 0,
          qty: 0,
          wholesaleAmount: product ? 0 : null,
          retailAmount: product?.retailPrice === null || !product ? null : 0,
          hasIssue: combo.hasIssue,
        };
      }),
    )
    .filter((row) => {
      if (!normalizedSearch) {
        return true;
      }

      return (
        row.jan.toLowerCase().includes(normalizedSearch) ||
        row.productName.toLowerCase().includes(normalizedSearch)
      );
    })
    .sort((a, b) => {
      const dateCompare = a.date.localeCompare(b.date);
      if (dateCompare !== 0) {
        return dateCompare;
      }

      const storeCompare = a.storeName.localeCompare(b.storeName, "ja");
      if (storeCompare !== 0) {
        return storeCompare;
      }

      return a.jan.localeCompare(b.jan, "ja");
    });
}

function buildSellInStoreOptions({
  orders,
  products,
  stores,
  startDate,
  endDate,
  search,
}: {
  orders: Order[];
  products: Product[];
  stores: Store[];
  startDate: string;
  endDate: string;
  search: string;
}) {
  const normalizedStartDate = normalizeDateValue(startDate);
  const normalizedEndDate = normalizeDateValue(endDate);
  const normalizedSearch = search.trim().toLowerCase();
  const productsByKey = new Map(products.map((product) => [`${product.clientId}:${product.jan}`, product]));
  const orderStoreNames = orders
    .filter((order) => {
      const orderDate = normalizeDateValue(order.orderDate);

      return orderDate >= normalizedStartDate && orderDate <= normalizedEndDate;
    })
    .flatMap((order) =>
      order.lines
        .filter((line) => {
          if (!normalizedSearch) {
            return true;
          }

          const product = productsByKey.get(`${order.clientId}:${line.jan}`);
          return (
            line.jan.toLowerCase().includes(normalizedSearch) ||
            (product?.name ?? "").toLowerCase().includes(normalizedSearch)
          );
        })
        .map((line) => getOrderStoreName(order, stores)),
    );

  return Array.from(new Set(orderStoreNames)).sort((a, b) => a.localeCompare(b, "ja"));
}

function countSellInOrders({
  orders,
  products,
  stores,
  startDate,
  endDate,
  storeFilter,
  search,
}: {
  orders: Order[];
  products: Product[];
  stores: Store[];
  startDate: string;
  endDate: string;
  storeFilter: string;
  search: string;
}) {
  const days = buildDateRange(startDate, endDate);
  const normalizedSearch = search.trim().toLowerCase();
  const productsByKey = new Map(products.map((product) => [`${product.clientId}:${product.jan}`, product]));

  return orders.filter((order) => {
    if (!days.includes(normalizeDateValue(order.orderDate))) {
      return false;
    }

    return order.lines.some((line) => {
      const storeName = getOrderStoreName(order, stores);
      const product = productsByKey.get(`${order.clientId}:${line.jan}`);

      if (storeFilter !== "all" && storeName !== storeFilter) {
        return false;
      }

      if (!normalizedSearch) {
        return true;
      }

      return (
        line.jan.toLowerCase().includes(normalizedSearch) ||
        (product?.name ?? "").toLowerCase().includes(normalizedSearch)
      );
    });
  }).length;
}

function buildSellInKey(date: string, storeName: string, jan: string) {
  return `${date}::${storeName}::${jan}`;
}

function buildSellInComboKey(storeName: string, jan: string) {
  return `${storeName}::${jan}`;
}

function buildDateRange(startDate: string, endDate: string) {
  const start = parseDateOnly(startDate);
  const end = parseDateOnly(endDate);

  if (!start || !end || start > end) {
    return [];
  }

  const dates: string[] = [];
  const cursor = new Date(start);

  while (cursor <= end) {
    dates.push(formatDateOnly(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  return dates;
}

function parseDateOnly(value: string) {
  const normalized = normalizeDateValue(value);

  if (!normalized) {
    return null;
  }

  const date = new Date(`${normalized}T00:00:00`);

  return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeDateValue(value: string) {
  if (!value) {
    return "";
  }

  const normalized = value.replaceAll("/", "-").trim();
  const date = new Date(normalized);

  if (!Number.isNaN(date.getTime())) {
    return formatDateOnly(date);
  }

  return normalized.slice(0, 10);
}

function formatDateOnly(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function getCurrentMonthStartValue() {
  const now = new Date();

  return formatDateOnly(new Date(now.getFullYear(), now.getMonth(), 1));
}

function getCurrentMonthEndValue() {
  const now = new Date();

  return formatDateOnly(new Date(now.getFullYear(), now.getMonth() + 1, 0));
}

// 前月ペース比は「開始が某月1日・終了がその月末」の期間だけ対象。未来月は比較しない。
// 期待値 = 前月の全日合計 ÷ 前月の暦日数 × 経過日数(今月なら1日〜今日、過去月ならその月の全日)。
function buildSellInPaceContext(startDate: string, endDate: string) {
  const start = parseDateOnly(startDate);
  const end = parseDateOnly(endDate);

  if (!start || !end || start.getDate() !== 1) {
    return null;
  }

  const monthEnd = new Date(start.getFullYear(), start.getMonth() + 1, 0);

  if (end.getTime() !== monthEnd.getTime()) {
    return null;
  }

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (start > today) {
    return null;
  }

  const elapsedDays = monthEnd <= today ? monthEnd.getDate() : today.getDate();
  const previousMonthEnd = new Date(start.getFullYear(), start.getMonth(), 0);

  return {
    elapsedDays,
    previousMonthDays: previousMonthEnd.getDate(),
    previousStartDate: formatDateOnly(new Date(start.getFullYear(), start.getMonth() - 1, 1)),
    previousEndDate: formatDateOnly(previousMonthEnd),
  };
}

function addNullableAmounts(current: number | null, next: number | null) {
  if (current === null || next === null) {
    return null;
  }

  return current + next;
}

function sumNullableAmounts(values: (number | null)[]) {
  if (values.some((value) => value === null)) {
    return null;
  }

  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function buildSellInDailyChartRows(rows: SellInRow[]): SellInChartRow[] {
  const rowsByDate = new Map<string, SellInChartRow>();

  rows.forEach((row) => {
    const current = rowsByDate.get(row.date) ?? {
      label: row.date,
      qty: 0,
      wholesaleAmount: 0,
      retailAmount: 0,
    };

    rowsByDate.set(row.date, {
      ...current,
      qty: current.qty + row.qty,
      wholesaleAmount: addNullableAmounts(current.wholesaleAmount, row.wholesaleAmount),
      retailAmount: addNullableAmounts(current.retailAmount, row.retailAmount),
    });
  });

  return Array.from(rowsByDate.values()).sort((a, b) => a.label.localeCompare(b.label));
}

function buildSellInProductChartRows(rows: SellInRow[]): SellInChartRow[] {
  const rowsByProduct = new Map<string, SellInChartRow>();

  rows.forEach((row) => {
    const label = row.productName;
    const current = rowsByProduct.get(label) ?? {
      label,
      qty: 0,
      wholesaleAmount: 0,
      retailAmount: 0,
    };

    rowsByProduct.set(label, {
      ...current,
      qty: current.qty + row.qty,
      wholesaleAmount: addNullableAmounts(current.wholesaleAmount, row.wholesaleAmount),
      retailAmount: addNullableAmounts(current.retailAmount, row.retailAmount),
    });
  });

  return Array.from(rowsByProduct.values())
    .sort((a, b) => b.qty - a.qty || a.label.localeCompare(b.label, "ja"))
    .slice(0, 8);
}

function formatChartDateLabel(value: string) {
  const [, month, day] = value.split("-");

  return month && day ? `${Number(month)}/${Number(day)}` : value;
}

function formatChartAmount(value: number | null) {
  if (value === null) {
    return "-";
  }

  if (value >= 10000) {
    return `${Math.round(value / 1000) / 10}万`;
  }

  return value.toLocaleString();
}

function getNiceChartMax(value: number) {
  if (!Number.isFinite(value) || value <= 0) {
    return 1;
  }

  const exponent = Math.floor(Math.log10(value));
  const base = 10 ** exponent;
  const fraction = value / base;
  const niceFraction =
    fraction <= 1 ? 1 :
    fraction <= 1.5 ? 1.5 :
    fraction <= 2 ? 2 :
    fraction <= 3 ? 3 :
    fraction <= 5 ? 5 :
    10;

  return niceFraction * base;
}

function buildSellInExportRows(rows: SellInRow[]) {
  return rows.map((row) => ({
    日付: row.date,
    店舗: row.storeName,
    JAN: row.jan,
    商品名: row.productName,
    発注件数: row.orderCount,
    数量: row.qty,
    下代: row.wholesaleAmount ?? "未計算",
    上代: row.retailAmount ?? "未計算",
  }));
}

function buildSellInExportFileName(extension: "csv" | "xlsx", startDate: string, endDate: string) {
  const period = startDate && endDate ? `${startDate}_${endDate}` : getCurrentMonthValue();

  return `sell-in-${period}.${extension}`;
}

function getCurrentMonthValue() {
  return normalizeMonthValue(new Date().toISOString());
}

function OrderCard({
  order,
  storeName,
  stores,
  products,
  isSaving,
  hasExportedCsv,
  onConfirm,
  onUndo,
  onShip,
  onDelete,
  onExportCooola,
  onUpdateArrivalDueDate,
  onUpdateStoreName,
}: {
  order: Order;
  storeName: string;
  stores: Store[];
  products: Product[];
  isSaving: boolean;
  hasExportedCsv: boolean;
  onConfirm: () => void;
  onUndo: () => void;
  onShip: () => void;
  onDelete: () => void;
  onExportCooola: () => void;
  onUpdateArrivalDueDate: (arrivalDueDate: string) => void;
  onUpdateStoreName: (storeName: string) => Promise<boolean>;
}) {
  const amount = order.lines.reduce(
    (sum, line) => sum + calculateLineAmount(order, line, products),
    0,
  );
  const reviewReasons = getOrderDisplayReviewReasons(order, stores);
  const showStoreConfirmation = needsStoreConfirmation(order, stores);
  const showNeedsReviewBadge = shouldShowOrderNeedsReviewBadge(order, stores);
  const [isStoreDialogOpen, setIsStoreDialogOpen] = useState(showStoreConfirmation);
  const displayStoreName = formatOrderStoreDisplayName(storeName);

  useEffect(() => {
    if (showStoreConfirmation && order.status === "imported") {
      setIsStoreDialogOpen(true);
    }
  }, [order.id, order.status, showStoreConfirmation]);

  return (
    <>
      {isStoreDialogOpen && showStoreConfirmation ? (
        <StoreConfirmationDialog
          order={order}
          isSaving={isSaving}
          onClose={() => setIsStoreDialogOpen(false)}
          onConfirmNoStore={async () => {
            const saved = await onUpdateStoreName(ORDER_STORE_NONE);
            if (saved) {
              setIsStoreDialogOpen(false);
            }
          }}
          onConfirmSpecificStore={async (nextStoreName) => {
            const saved = await onUpdateStoreName(nextStoreName);
            if (saved) {
              setIsStoreDialogOpen(false);
            }
          }}
        />
      ) : null}
    <Card size="sm" className={getOrderCardClassName(order, showNeedsReviewBadge)}>
      <CardHeader>
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-3 py-1 shadow-xs">
                発注番号 {order.orderNo}
              </span>
            </CardTitle>
            {showNeedsReviewBadge ? (
              <Badge variant="secondary" className="border border-amber-200 bg-amber-100 text-amber-900">
                要確認
              </Badge>
            ) : null}
            <label className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700">
              到着指定日
              <input
                type="date"
                value={order.arrivalDueDate}
                disabled={isSaving}
                className="bg-transparent text-xs outline-none"
                onChange={(event) => onUpdateArrivalDueDate(event.target.value)}
              />
            </label>
            <StatusBadge status={order.status} />
          </div>
          <CardDescription>
            {formatOrderCardDescription(order)}
          </CardDescription>
        </div>
        <CardAction>
        <div className="flex flex-wrap justify-end gap-2">
          {order.status === "imported" ? (
            <Button
              type="button"
              disabled={isSaving}
              onClick={onConfirm}
            >
              {isSaving ? "保存中..." : "チェック済みにする"}
            </Button>
          ) : null}
          {order.status === "shipped" ? (
            <Button
              variant="outline"
              className="!bg-black !text-white hover:!bg-black/85"
              type="button"
              disabled={isSaving}
              onClick={onExportCooola}
            >
              CSVファイルを出力
            </Button>
          ) : null}
          {order.status === "shipped" ? (
            <Button
              variant="default"
              type="button"
              aria-pressed={order.status === "shipped"}
              disabled={isSaving}
              onClick={onShip}
            >
              {isSaving ? "保存中..." : "発送済み"}
            </Button>
          ) : null}
          {order.status === "imported" || order.status === "confirmed" ? (
            <Button
              variant="destructive"
              size="icon"
              type="button"
              disabled={isSaving}
              onClick={onDelete}
              aria-label="削除"
              title="削除"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
          <OrderActionMenu
            order={order}
            isSaving={isSaving}
            onUndo={onUndo}
          />
        </div>
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {reviewReasons.length > 0 ? (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {reviewReasons.join(" / ")}
          </p>
        ) : null}
        {showStoreConfirmation ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <p className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{STORE_SKIP_CONFIRMATION_MESSAGE}</span>
            </p>
            <Button type="button" variant="outline" size="sm" disabled={isSaving} onClick={() => setIsStoreDialogOpen(true)}>
              確認する
            </Button>
          </div>
        ) : null}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>JAN</TableHead>
              <TableHead>商品名</TableHead>
              <TableHead>
                <span className="inline-flex items-center gap-1">
                  店舗
                  {showStoreConfirmation ? (
                    <button
                      type="button"
                      className="inline-flex"
                      aria-label={STORE_SKIP_CONFIRMATION_MESSAGE}
                      onClick={() => setIsStoreDialogOpen(true)}
                    >
                      <TriangleAlert className="h-3.5 w-3.5 text-amber-600" />
                    </button>
                  ) : null}
                </span>
              </TableHead>
              <TableHead>COOOLaコード</TableHead>
              <TableHead>数量</TableHead>
              <TableHead>単価</TableHead>
              <TableHead>金額</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.lines.map((line) => {
              const product = products.find(
                (candidate) => candidate.clientId === order.clientId && candidate.jan === line.jan,
              );
              const unitPrice =
                order.status === "imported"
                  ? product?.wholesalePrice ?? 0
                  : line.unitPriceSnapshot ?? 0;

              return (
                <TableRow key={line.id}>
                  <TableCell className="font-mono text-xs">
                    {line.jan}
                  </TableCell>
                  <TableCell>{product?.name ?? "未登録"}</TableCell>
                  <TableCell>{displayStoreName}</TableCell>
                  <TableCell>{product?.cooolaCode ?? "-"}</TableCell>
                  <TableCell>{line.qty}</TableCell>
                  <TableCell>
                    {unitPrice.toLocaleString()}円
                  </TableCell>
                  <TableCell>
                    {calculateLineAmount(order, line, products).toLocaleString()}円
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>

        {order.status === "confirmed" ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50/70 p-3">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-semibold text-blue-900">
                次の作業: メーカーCSVを出力
              </p>
              <p className="text-xs text-blue-800">
                {hasExportedCsv
                  ? "CSV出力済みです。発送済みにできます。"
                  : "CSVを出力してから、発送済みにしてください。"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                className="!bg-black !text-white hover:!bg-black/85"
                disabled={isSaving}
                onClick={onExportCooola}
              >
                メーカーCSVを出力
              </Button>
              <Button
                type="button"
                variant={hasExportedCsv ? "default" : "outline"}
                disabled={isSaving}
                onClick={onShip}
              >
                {isSaving ? "保存中..." : "発送済みにする"}
              </Button>
            </div>
          </div>
        ) : null}

      <p className="text-right text-sm font-semibold">合計 {amount.toLocaleString()}円</p>
      </CardContent>
    </Card>
    </>
  );
}

function StoreConfirmationDialog({
  order,
  isSaving,
  onClose,
  onConfirmNoStore,
  onConfirmSpecificStore,
}: {
  order: Order;
  isSaving: boolean;
  onClose: () => void;
  onConfirmNoStore: () => Promise<void>;
  onConfirmSpecificStore: (storeName: string) => Promise<void>;
}) {
  const suggestedStoreName = getSuggestedStoreNameFromMemo(order);
  const [mode, setMode] = useState<"choice" | "specific">("choice");
  const [storeNameInput, setStoreNameInput] = useState(suggestedStoreName);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="store-confirmation-title"
        className="w-full max-w-md rounded-xl border bg-background p-6 shadow-xl"
      >
        <div className="flex items-start gap-3">
          <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <h2 id="store-confirmation-title" className="text-lg font-semibold">
                {STORE_SKIP_CONFIRMATION_MESSAGE}
              </h2>
              {suggestedStoreName ? (
                <p className="text-sm text-muted-foreground">
                  備考欄: {suggestedStoreName}
                </p>
              ) : null}
            </div>

            {mode === "choice" ? (
              <div className="flex flex-col gap-2">
                <Button type="button" disabled={isSaving} onClick={() => void onConfirmNoStore()}>
                  店舗なしで進める
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSaving}
                  onClick={() => {
                    setStoreNameInput(suggestedStoreName);
                    setMode("specific");
                  }}
                >
                  特定店舗からの発注です
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <Field>
                  <FieldLabel>店舗名</FieldLabel>
                  <Input
                    value={storeNameInput}
                    placeholder="店舗名を入力"
                    disabled={isSaving}
                    onChange={(event) => setStoreNameInput(event.target.value)}
                  />
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={isSaving || !storeNameInput.trim()}
                    onClick={() => void onConfirmSpecificStore(storeNameInput.trim())}
                  >
                    店舗名を保存
                  </Button>
                  <Button type="button" variant="outline" disabled={isSaving} onClick={() => setMode("choice")}>
                    戻る
                  </Button>
                </div>
              </div>
            )}

            <Button type="button" variant="ghost" disabled={isSaving} onClick={onClose}>
              あとで確認
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function OrderActionMenu({
  order,
  isSaving,
  onUndo,
}: {
  order: Order;
  isSaving: boolean;
  onUndo: () => void;
}) {
  const canUndo = order.status === "confirmed";

  if (!canUndo) {
    return null;
  }

  return (
    <details className="relative">
      <summary className="inline-flex h-9 cursor-pointer list-none items-center justify-center rounded-md border bg-background px-3 text-sm font-medium shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground [&::-webkit-details-marker]:hidden">
        その他
      </summary>
      <div className="absolute right-0 z-20 mt-2 flex min-w-44 flex-col overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
        <button
          type="button"
          disabled={isSaving}
          onClick={onUndo}
          className="rounded-sm px-3 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50"
        >
          チェックを取り消す
        </button>
      </div>
    </details>
  );
}

function formatOrderCardDescription(order: Order) {
  return [order.shipToName, order.shipToAddress, order.sourceFile]
    .filter((value) => value && value !== "PDF発注書")
    .join(" / ");
}

function isOrderInPeriod(
  order: Order,
  period: OrderPeriodFilter,
  startDate: string,
  endDate: string,
) {
  if (period === "all") {
    return true;
  }

  const importedAt = new Date(order.importedAt);

  if (Number.isNaN(importedAt.getTime())) {
    return false;
  }

  if (period === "thisMonth" || period === "lastMonth") {
    const now = new Date();
    const targetYear = period === "thisMonth" ? now.getFullYear() : getPreviousMonthDate(now).getFullYear();
    const targetMonth = period === "thisMonth" ? now.getMonth() : getPreviousMonthDate(now).getMonth();

    return importedAt.getFullYear() === targetYear && importedAt.getMonth() === targetMonth;
  }

  const start = startDate ? new Date(`${startDate}T00:00:00`) : null;
  const end = endDate ? new Date(`${endDate}T23:59:59.999`) : null;

  if (start && importedAt < start) {
    return false;
  }

  if (end && importedAt > end) {
    return false;
  }

  return true;
}

function getPreviousMonthDate(date: Date) {
  return new Date(date.getFullYear(), date.getMonth() - 1, 1);
}

function StatusBadge({ status }: { status: string }) {
  const className = getStatusBadgeClassName(status);
  const variant =
    status === "saved" || status === "confirmed"
      ? "default"
      : status === "blocked"
        ? "destructive"
        : "secondary";

  return (
    <Badge variant={variant} className={className}>{getStatusLabel(status)}</Badge>
  );
}

function getOrderCardClassName(order: Order, showNeedsReviewBadge = order.needsReview) {
  if (showNeedsReviewBadge && order.status === "imported") {
    return "border border-amber-300 bg-amber-50/80 ring-amber-200";
  }

  return getOrderStatusCardClassName(order.status);
}

function getOrderStatusCardClassName(status: Order["status"]) {
  if (status === "imported") {
    return "border border-red-200 bg-red-50/75 ring-red-200";
  }

  if (status === "confirmed") {
    return "border border-yellow-200 bg-yellow-50/85 ring-yellow-200";
  }

  if (status === "shipped") {
    return "border border-slate-200 bg-slate-100 text-slate-700 ring-slate-200";
  }

  return undefined;
}

function getStatusBadgeClassName(status: string) {
  if (status === "imported") {
    return "border border-red-200 bg-red-100 text-red-700";
  }

  if (status === "confirmed") {
    return "border border-yellow-300 bg-yellow-100 text-yellow-900";
  }

  if (status === "shipped") {
    return "border border-slate-300 bg-slate-300 text-slate-800";
  }

  return undefined;
}

function formatOperatorLabel(operatorName?: string) {
  return operatorName ? `担当者: ${operatorName}` : "担当者: 未記録";
}

function getDeletionTargetLabel(targetType: DeletionLog["targetType"]) {
  if (targetType === "import_batch") {
    return "発注書";
  }

  return "受注";
}

function getStatusLabel(status: string) {
  const labels: Record<string, string> = {
    imported: "取込済み",
    confirmed: "チェック済み",
    shipping_instructed: "出荷指示済み",
    shipped: "発送済み",
    saved: "保存成功",
    blocked: "要確認",
  };

  return labels[status] ?? status;
}

function buildImportBatch(
  fileName: string,
  status: ImportBatch["status"],
  errors: ImportError[],
  fileStoragePath?: string,
  fileUrl?: string,
  operatorName?: string,
): ImportBatch {
  return {
    id: createId(),
    fileName,
    clientId: "",
    supplierId: "",
    fileStoragePath,
    fileUrl,
    importedAt: new Date().toISOString(),
    status,
    operatorName,
    errors,
  };
}

function buildOrderMergeKey(order: Pick<Order, "clientId" | "supplierId" | "orderNo">) {
  return `${order.clientId}:${order.supplierId}:${order.orderNo}`;
}

function dedupeOrdersByKey(orders: Order[]) {
  const merged = new Map<string, Order>();

  orders.forEach((order) => {
    merged.set(buildOrderMergeKey(order), order);
  });

  return Array.from(merged.values());
}

function mergeImportedOrders(current: Order[], importedOrders: Order[]) {
  const importedKeys = new Set(importedOrders.map((order) => buildOrderMergeKey(order)));

  return dedupeOrdersByKey([
    ...current.filter((order) => !importedKeys.has(buildOrderMergeKey(order))),
    ...importedOrders,
  ]);
}

function applySavedOrderIds(orders: Order[], orderIds?: Record<string, string>) {
  if (!orderIds) {
    return orders;
  }

  return orders.map((order) => ({
    ...order,
    id: orderIds[order.orderNo] ?? order.id,
  }));
}

async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(`処理がタイムアウトしました（${Math.round(timeoutMs / 1000)}秒）。時間をおいて再試行するか、Excel/CSVでアップロードしてください。`);
    }

    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function readParsePdfResponse(response: Response): Promise<{
  extractionMethod?: "pdf-text" | "ocr" | "mac-vision" | "cloud-vision";
  confidence?: number;
  pages?: number;
  text?: string;
  error?: string;
}> {
  const rawBody = await response.text();
  const contentType = response.headers.get("content-type") ?? "";

  if (!contentType.includes("application/json")) {
    const body = rawBody.replace(/\s+/g, " ").trim();
    const isHtmlError = body.startsWith("<!DOCTYPE") || body.startsWith("<html");
    const isGatewayError = body.startsWith("An error");

    throw new Error(
      isHtmlError || isGatewayError
        ? `PDF読み取りAPIがサーバーエラー（${response.status}）で応答しました。Excel/CSVでのアップロードもお試しください。`
        : `PDF読み取りAPIから不正な応答が返されました（${response.status}）。`,
    );
  }

  try {
    return JSON.parse(rawBody) as {
      extractionMethod?: "pdf-text" | "ocr" | "mac-vision" | "cloud-vision";
      confidence?: number;
      pages?: number;
      text?: string;
      error?: string;
    };
  } catch {
    throw new Error(
      `PDF読み取りAPIの応答を解釈できませんでした（${response.status}）。`,
    );
  }
}

async function readFileForImport(file: File): Promise<FileReadResult> {
  const fileName = file.name.toLowerCase();

  if (file.type !== "application/pdf" && !fileName.endsWith(".pdf")) {
    throw new Error("発注ファイルはPDFのみアップロードできます。");
  }

  const formData = new FormData();
  formData.append("file", file);

  const response = await fetchWithTimeout(
    "/api/parse-pdf",
    {
      method: "POST",
      body: formData,
    },
    55_000,
  );
  const result = await readParsePdfResponse(response);

  if (!response.ok || !result.text) {
    throw new Error(result.error ?? `PDFを読めませんでした（${response.status}）。`);
  }

  return {
    type: "pdf",
    extractionMethod: result.extractionMethod ?? "pdf-text",
    confidence: result.confidence,
    pages: result.pages ?? 0,
    text: result.text,
  };
}

async function readRowsFromSpreadsheetFile(file: File) {
  const fileName = file.name.toLowerCase();

  if (fileName.endsWith(".xlsx") || fileName.endsWith(".xls")) {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];

    return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
  }

  if (fileName.endsWith(".csv")) {
    const text = await readCsvText(file);

    return new Promise<Record<string, unknown>[]>((resolve, reject) => {
      Papa.parse<Record<string, unknown>>(text, {
        header: true,
        skipEmptyLines: true,
        complete: (result) => resolve(result.data),
        error: reject,
      });
    });
  }

  throw new Error("ExcelまたはCSVファイルをアップロードしてください。");
}

async function readCsvText(file: File) {
  const buffer = await file.arrayBuffer();
  const utf8Text = new TextDecoder("utf-8").decode(buffer);

  if (!utf8Text.includes("\uFFFD")) {
    return utf8Text;
  }

  return new TextDecoder("shift-jis").decode(buffer);
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    const message = error.message;

    if (message.includes("is not valid JSON") || message.includes("Unexpected token")) {
      return "サーバーとの通信に失敗しました。処理がタイムアウトした可能性があります。";
    }

    return message;
  }

  return "不明なエラーです";
}

function showImportErrorPopup(
  errors: ImportError[],
  heading = "発注ファイルの取り込みでエラーが発生しました。",
  options?: { selectedClientName?: string },
) {
  window.alert(formatImportErrorMessage(errors, heading, options));
}

function formatImportErrorMessage(
  errors: ImportError[],
  heading: string,
  options?: { selectedClientName?: string },
) {
  const visibleErrors = errors.slice(0, 10);
  const errorLines = visibleErrors.map((error) => {
    const location = error.row > 0 ? `${error.row}行目` : "ファイル全体";
    return `・${location}: ${error.message}`;
  });
  const remainingCount = errors.length - visibleErrors.length;

  if (remainingCount > 0) {
    errorLines.push(`・ほか${remainingCount}件のエラーがあります。`);
  }

  const hasJanErrors = errors.some((error) => error.field === "jan");
  const clientGuidance = hasJanErrors
    ? [
        "",
        "クライアントが一致していますか？？",
        "商品マスタのJANはクライアントごとに管理されています。",
        options?.selectedClientName
          ? `現在選択中のクライアント: ${options.selectedClientName}`
          : "画面上部のクライアント選択を確認してください。",
      ]
    : [];

  return [heading, ...clientGuidance, "", "エラー理由:", ...errorLines].join("\n");
}

function formatTaxRate(taxRate: number) {
  const option = taxRateOptions.find((candidate) => Number(candidate.value) === taxRate);

  if (option) {
    return option.label;
  }

  return `${Math.round(taxRate * 1000) / 10}%`;
}

function formatComputedPayoutRateInput(
  wholesalePrice: number,
  retailPrice: number | null,
) {
  const payoutRate = calculatePayoutRateFromPrices(wholesalePrice, retailPrice);
  return payoutRate === null ? "" : formatRatePercentInput(payoutRate);
}

function parseRatePercent(value: string) {
  if (!value) {
    return null;
  }

  const normalized = value.replace("%", "").trim();
  const rate = Number(normalized);

  if (!Number.isFinite(rate)) {
    return null;
  }

  return rate / 100;
}

function formatNullableCurrency(value: number | null) {
  return value === null ? "未設定" : `${value.toLocaleString()}円`;
}

function formatSignedNumber(value: number) {
  return value > 0 ? `+${value.toLocaleString()}` : value.toLocaleString();
}

function getPaceDiffToneClass(value: number) {
  if (value > 0) {
    return "text-emerald-600";
  }

  return value < 0 ? "text-red-600" : "text-muted-foreground";
}

function formatNullableRate(value: number | null) {
  return value === null ? "未設定" : `${formatRatePercentInput(value)}%`;
}

function formatRatePercentInput(value: number) {
  return (Math.round(value * 1000000) / 10000).toString();
}

function downloadTextFile({
  fileName,
  text,
  type,
}: {
  fileName: string;
  text: string;
  type: string;
}) {
  const blob = new Blob([`\uFEFF${text}`], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function downloadFileFromUrl(url: string, fileName: string) {
  try {
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error("ファイルを取得できませんでした。");
    }

    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");

    anchor.href = objectUrl;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(objectUrl);
  } catch (error) {
    window.alert(getErrorMessage(error));
  }
}

async function downloadOrderFile(path?: string, url?: string, fileName = "発注書.pdf") {
  const result = path ? await createOrderFileDownloadUrl(path) : null;

  if (result && !result.ok) {
    window.alert(result.message);
    return;
  }

  const downloadUrl = result?.url ?? url;

  if (!downloadUrl) {
    window.alert("PDFファイルの保存パスがありません。");
    return;
  }

  await downloadFileFromUrl(downloadUrl, fileName);
}

async function openOrderFile(path?: string, url?: string) {
  const result = path ? await createOrderFileDownloadUrl(path) : null;

  if (result && !result.ok) {
    window.alert(result.message);
    return;
  }

  const viewUrl = result?.url ?? url;

  if (!viewUrl) {
    window.alert("PDFファイルの保存パスがありません。");
    return;
  }

  window.open(viewUrl, "_blank", "noopener,noreferrer");
}

function isPdfFile(file: File) {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}
