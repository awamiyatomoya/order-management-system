"use server";

import { revalidatePath } from "next/cache";
import {
  normalizeSelloutProductNameKey,
  parseSelloutWorkbook,
  summarizeSelloutEntries,
} from "@/lib/sellout-parsers";
import {
  buildStoreLocationLookup,
  resolveStoreLocationMatch,
  type StoreLocation,
} from "@/lib/store-location-matching";
import {
  belongsToStoreLocationChain,
  hasOfficialChainStoreMaster,
} from "@/lib/store-location-groups";
import {
  findDuplicateSelloutImport,
  formatSelloutPeriodLabel,
  resolveImportedSelloutStore,
} from "@/lib/sellout-store-match";
import { ensureOfficialChainStoreLocationsFromOfficialSite } from "@/lib/supabase/store-location-actions";
import { readStoreLocationRecords } from "@/lib/supabase/store-location-actions";
import type { SelloutEntry, SelloutImport } from "@/lib/types";
import { createId } from "@/lib/uuid";
import { evaluateSelloutClientGuard } from "@/lib/sellout-client-guard";
import { requirePermission } from "@/lib/supabase/auth-actions";
import { createServerSupabaseClient, hasSupabaseServerEnv } from "./server";

export type ImportSelloutResult =
  | {
      ok: true;
      savedToSupabase: boolean;
      importBatch: SelloutImport;
      entries: SelloutEntry[];
      message: string;
    }
  | {
      ok: false;
      message: string;
    };

export async function importSelloutWorkbook(formData: FormData): Promise<ImportSelloutResult> {
  const access = await requirePermission("sellOut", "create");
  if (!access.ok) {
    return access;
  }

  const clientId = String(formData.get("clientId") ?? "");
  const file = formData.get("file");

  if (!clientId || !(file instanceof File) || file.size === 0) {
    return {
      ok: false,
      message: "セルアウトファイルの取込に必要な情報が不足しています。",
    };
  }

  const fileBuffer = await file.arrayBuffer();
  let parsed;

  try {
    parsed = parseSelloutWorkbook(fileBuffer, undefined, { fileName: file.name });
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "セルアウトファイルを読み取れませんでした。",
    };
  }

  // JAN列のないピボット形式は、過去取込と商品マスタの商品名からJANを補完する
  if (parsed.entries.some((entry) => !entry.jan) && hasSupabaseServerEnv()) {
    const janByName = await readSelloutJanByProductName(clientId, parsed.retailer);
    parsed = {
      ...parsed,
      entries: parsed.entries.map((entry) =>
        entry.jan
          ? entry
          : {
              ...entry,
              jan: janByName.get(normalizeSelloutProductNameKey(entry.productName)) ?? "",
            },
      ),
    };

    const unresolvedNames = [
      ...new Set(
        parsed.entries
          .filter((entry) => !entry.jan)
          .map((entry) => entry.productName.trim() || "（商品名なし）"),
      ),
    ];
    if (unresolvedNames.length > 0) {
      return {
        ok: false,
        message: `JANを特定できない商品があるため取り込みません: ${unresolvedNames.slice(0, 5).join("、")}。このファイルにはJAN列がないため、同じ商品名でJAN付きの明細（売上データ照会シート）を先に取り込むか、商品マスタの商品名をPOSの表記に合わせてください。`,
      };
    }
  }

  if (hasSupabaseServerEnv()) {
    const catalog = await readSelloutProductCatalog();
    const selectedClientName = catalog.clientNames.get(clientId) || "今のクライアント";
    const guard = evaluateSelloutClientGuard({
      selectedClientId: clientId,
      selectedClientName,
      jans: parsed.entries.map((entry) => entry.jan),
      catalog: catalog.entries,
    });
    if (!guard.ok) {
      return guard;
    }
  }

  await ensureStoreLocationsForRetailer(parsed.retailer);
  const storeLocations = await readStoreLocationRecords();
  const lookup = buildSelloutStoreLocationLookup(storeLocations, parsed.retailer);
  const introducedStoreCodes = await loadIntroducedStoreCodes(
    clientId,
    parsed.retailer,
    storeLocations,
  );

  const enrichedEntries = parsed.entries.map((entry) => {
    const matched = resolveImportedSelloutStore(entry, parsed.retailer, lookup, {
      introducedStoreCodes,
    });
    return {
      ...entry,
      storeCode: matched.storeCode,
      matchedStoreCode: matched.matchedStoreCode,
      matchedStoreName: matched.matchedStoreName,
    };
  });

  const summary = summarizeSelloutEntries(enrichedEntries);
  const importId = createId();
  const importedAt = new Date().toISOString();
  let fileStoragePath = "";

  if (hasSupabaseServerEnv()) {
    const existing = await readSelloutImports(clientId);
    const duplicate = findDuplicateSelloutImport(existing, {
      retailer: parsed.retailer,
      periodStart: parsed.periodStart,
      periodEnd: parsed.periodEnd,
    });
    if (duplicate) {
      return {
        ok: false,
        message: `${parsed.retailer}（${formatSelloutPeriodLabel(parsed.periodStart, parsed.periodEnd)}）はすでに取り込んでいます。同じデータを二重に入れることはできません。やり直す場合は「取込ファイル」から削除してから上げてください。`,
      };
    }
  }

  // 元ファイルの保存は「取込ファイル」画面からのダウンロード用の控え。
  // 失敗しても売上データの取込は止めず、メッセージで知らせる。
  let storageWarning = "";
  if (hasSupabaseServerEnv()) {
    const uploadResult = await uploadSelloutFileToStorage(clientId, file, fileBuffer);
    if (uploadResult.ok) {
      fileStoragePath = uploadResult.path;
    } else {
      console.error(uploadResult.message);
      storageWarning = `（※元ファイルの保存には失敗したため、取込ファイル画面からのダウンロードはできません: ${uploadResult.message}）`;
    }
  }

  const importBatch: SelloutImport = {
    id: importId,
    clientId,
    fileName: file.name,
    fileStoragePath: fileStoragePath || undefined,
    profileKey: parsed.profileKey,
    retailer: parsed.retailer,
    layoutType: parsed.layoutType,
    periodStart: parsed.periodStart,
    periodEnd: parsed.periodEnd,
    importedAt,
    entryCount: summary.entryCount,
    storeCount: summary.storeCount,
    totalQty: summary.totalQty,
    totalAmount: summary.totalAmount,
  };

  const entries: SelloutEntry[] = enrichedEntries.map((entry) => ({
    id: createId(),
    importId,
    clientId,
    periodStart: entry.periodStart,
    periodEnd: entry.periodEnd,
    retailer: entry.retailer,
    storeCode: entry.storeCode,
    storeName: entry.storeName,
    matchedStoreCode: entry.matchedStoreCode,
    matchedStoreName: entry.matchedStoreName,
    jan: entry.jan,
    productName: entry.productName,
    qty: entry.qty,
    amount: entry.amount,
    stock: entry.stock,
  }));

  if (!hasSupabaseServerEnv()) {
    return {
      ok: true,
      savedToSupabase: false,
      importBatch,
      entries,
      message: `${parsed.retailer} / ${parsed.profileKey} として ${summary.entryCount}件を読み取りました（DB未保存）。`,
    };
  }

  const supabase = createServerSupabaseClient();
  const { error: importError } = await supabase.from("sellout_imports").insert({
    id: importBatch.id,
    client_id: importBatch.clientId,
    file_name: importBatch.fileName,
    file_storage_path: importBatch.fileStoragePath || null,
    profile_key: importBatch.profileKey,
    retailer: importBatch.retailer,
    layout_type: importBatch.layoutType,
    period_start: importBatch.periodStart || null,
    period_end: importBatch.periodEnd || null,
    imported_at: importBatch.importedAt,
    entry_count: importBatch.entryCount,
    store_count: importBatch.storeCount,
    total_qty: importBatch.totalQty,
    total_amount: importBatch.totalAmount,
  });

  if (importError) {
    if (fileStoragePath) {
      await supabase.storage.from("sellout-files").remove([fileStoragePath]);
    }
    return {
      ok: false,
      message: `セルアウト取込の保存に失敗しました: ${importError.message}`,
    };
  }

  const chunkSize = 500;
  for (let offset = 0; offset < entries.length; offset += chunkSize) {
    const chunk = entries.slice(offset, offset + chunkSize).map((entry) => ({
      id: entry.id,
      import_id: entry.importId,
      client_id: entry.clientId,
      period_start: entry.periodStart || null,
      period_end: entry.periodEnd || null,
      retailer: entry.retailer,
      store_code: entry.storeCode,
      store_name: entry.storeName,
      matched_store_code: entry.matchedStoreCode,
      matched_store_name: entry.matchedStoreName,
      jan: entry.jan,
      product_name: entry.productName,
      qty: entry.qty,
      amount: entry.amount,
      stock: entry.stock,
    }));

    const { error: entriesError } = await supabase.from("sellout_entries").insert(chunk);
    if (entriesError) {
      await supabase.from("sellout_imports").delete().eq("id", importBatch.id);
      if (fileStoragePath) {
        await supabase.storage.from("sellout-files").remove([fileStoragePath]);
      }
      return {
        ok: false,
        message: `セルアウト明細の保存に失敗しました: ${entriesError.message}`,
      };
    }
  }

  revalidatePath("/sell-out");

  const periodLabel =
    importBatch.periodStart === importBatch.periodEnd
      ? importBatch.periodStart
      : `${importBatch.periodStart} 〜 ${importBatch.periodEnd}`;

  return {
    ok: true,
    savedToSupabase: true,
    importBatch,
    entries,
    message: `${importBatch.retailer}（${periodLabel}）として ${summary.entryCount}件 / ${summary.storeCount}店舗を取り込みました。${storageWarning}`,
  };
}

/**
 * 商品名→JANの対応表。商品マスタと、この小売の過去取込（JAN付き明細）から作る。
 * 同じ名前が複数のJANを指す場合は誤割当を避けるため対応から外す。
 */
async function readSelloutJanByProductName(clientId: string, retailer: string) {
  const map = new Map<string, string>();
  const ambiguousKeys = new Set<string>();

  const assign = (name: string | null, jan: string | null) => {
    const key = normalizeSelloutProductNameKey(String(name ?? ""));
    const janValue = String(jan ?? "").trim();
    if (!key || !janValue) {
      return;
    }

    const current = map.get(key);
    if (current && current !== janValue) {
      ambiguousKeys.add(key);
      return;
    }

    map.set(key, janValue);
  };

  const supabase = createServerSupabaseClient();
  const [productsResult, entriesResult] = await Promise.all([
    supabase.from("products").select("name, jan").eq("client_id", clientId),
    supabase
      .from("sellout_entries")
      .select("product_name, jan")
      .eq("client_id", clientId)
      .eq("retailer", retailer)
      .neq("jan", "")
      .limit(10000),
  ]);

  for (const row of productsResult.data ?? []) {
    assign(row.name, row.jan);
  }
  for (const row of entriesResult.data ?? []) {
    assign(row.product_name, row.jan);
  }

  for (const key of ambiguousKeys) {
    map.delete(key);
  }

  return map;
}

async function readSelloutProductCatalog() {
  const supabase = createServerSupabaseClient();
  const [productsResult, clientsResult] = await Promise.all([
    supabase.from("products").select("jan, client_id"),
    supabase.from("clients").select("id, name"),
  ]);

  const clientNames = new Map<string, string>();
  for (const client of clientsResult.data ?? []) {
    clientNames.set(String(client.id), String(client.name ?? ""));
  }

  return {
    clientNames,
    entries: (productsResult.data ?? []).map((row) => ({
      jan: String(row.jan ?? ""),
      clientId: String(row.client_id ?? ""),
      clientName: clientNames.get(String(row.client_id ?? "")) ?? "",
    })),
  };
}

async function readSelloutImports(clientId: string) {
  if (!clientId || !hasSupabaseServerEnv()) {
    return [] as SelloutImport[];
  }

  const supabase = createServerSupabaseClient();
  const { data: imports, error: importsError } = await supabase
    .from("sellout_imports")
    .select(
      "id, client_id, file_name, file_storage_path, profile_key, retailer, layout_type, period_start, period_end, imported_at, entry_count, store_count, total_qty, total_amount",
    )
    .eq("client_id", clientId)
    .order("imported_at", { ascending: false })
    .limit(100);

  if (importsError || !imports?.length) {
    return [] as SelloutImport[];
  }

  return imports.map(mapSelloutImport);
}

export async function readSelloutData(clientId: string) {
  if (!clientId || !hasSupabaseServerEnv()) {
    return {
      imports: [] as SelloutImport[],
      entries: [] as SelloutEntry[],
    };
  }

  const mappedImports = await readSelloutImports(clientId);

  if (mappedImports.length === 0) {
    return {
      imports: [] as SelloutImport[],
      entries: [] as SelloutEntry[],
    };
  }
  // 小売企業×対象期間ごとに最新取込だけ使う（月次ファイルを積み上げて見られるようにする）
  const activeImportIds = getLatestImportIdsByRetailerAndPeriod(mappedImports);
  if (activeImportIds.length === 0) {
    return {
      imports: mappedImports,
      entries: [] as SelloutEntry[],
    };
  }

  const supabase = createServerSupabaseClient();
  const { data: entries, error: entriesError } = await supabase
    .from("sellout_entries")
    .select(
      "id, import_id, client_id, period_start, period_end, retailer, store_code, store_name, matched_store_code, matched_store_name, jan, product_name, qty, amount, stock",
    )
    .in("import_id", activeImportIds)
    .order("store_name");

  if (entriesError) {
    return {
      imports: mappedImports,
      entries: [] as SelloutEntry[],
    };
  }

  return {
    imports: mappedImports,
    entries: (entries ?? []).map(mapSelloutEntry),
  };
}

/** imports は imported_at DESC 前提。同一小売×期間は最新1件だけ残す。 */
function getLatestImportIdsByRetailerAndPeriod(imports: SelloutImport[]) {
  const latestImportIdByKey = new Map<string, string>();

  imports.forEach((importBatch) => {
    const retailer = importBatch.retailer.trim();
    if (!retailer) {
      return;
    }

    const key = `${retailer}|${importBatch.periodStart}|${importBatch.periodEnd}`;
    if (!latestImportIdByKey.has(key)) {
      latestImportIdByKey.set(key, importBatch.id);
    }
  });

  return Array.from(latestImportIdByKey.values());
}

async function ensureStoreLocationsForRetailer(retailer: string) {
  if (retailer === "ロフト" || retailer === "ハンズ") {
    try {
      await ensureOfficialChainStoreLocationsFromOfficialSite(retailer);
    } catch {
      // 公式サイト取得に失敗しても既存マスタで続行する。
    }
  }
}

function buildSelloutStoreLocationLookup(
  storeLocations: Array<StoreLocation & { chainName?: string }>,
  retailer: string,
) {
  if (hasOfficialChainStoreMaster(retailer)) {
    const scoped = storeLocations.filter((location) =>
      belongsToStoreLocationChain(location, retailer),
    );
    if (scoped.length >= 5) {
      return buildStoreLocationLookup(scoped);
    }
  }

  return buildStoreLocationLookup(storeLocations);
}

export async function deleteSelloutImport(importId: string, clientId: string) {
  const access = await requirePermission("sellOut", "delete");
  if (!access.ok) {
    return access;
  }

  if (!importId || !clientId) {
    return { ok: false as const, message: "削除に必要な情報が不足しています。" };
  }

  if (!hasSupabaseServerEnv()) {
    return { ok: false as const, message: "セルアウト取込を削除できません。" };
  }

  const supabase = createServerSupabaseClient();
  const { data: importBatch, error: readError } = await supabase
    .from("sellout_imports")
    .select("id, file_storage_path")
    .eq("id", importId)
    .eq("client_id", clientId)
    .maybeSingle();

  if (readError || !importBatch) {
    return { ok: false as const, message: "削除する取込が見つかりません。" };
  }

  const { error: deleteError } = await supabase.from("sellout_imports").delete().eq("id", importId);
  if (deleteError) {
    return {
      ok: false as const,
      message: `セルアウト取込の削除に失敗しました: ${deleteError.message}`,
    };
  }

  if (importBatch.file_storage_path) {
    await supabase.storage.from("sellout-files").remove([importBatch.file_storage_path]);
  }

  revalidatePath("/sell-out");
  revalidatePath("/sell-out/files");

  return { ok: true as const, message: "取込を削除しました。" };
}

async function loadIntroducedStoreCodes(
  clientId: string,
  retailer: string,
  storeLocations: Array<StoreLocation & { chainName?: string }>,
) {
  const codes = new Set<string>();

  if (!clientId || !hasSupabaseServerEnv()) {
    return codes;
  }

  const supabase = createServerSupabaseClient();
  const { data: imports, error: importsError } = await supabase
    .from("store_introduction_imports")
    .select("id, chain_name, imported_at")
    .eq("client_id", clientId)
    .order("imported_at", { ascending: false });

  if (importsError || !imports?.length) {
    return codes;
  }

  const latestImportIdByChain = new Map<string, string>();
  imports.forEach((importBatch) => {
    const chainName = (importBatch.chain_name ?? "").trim();
    if (!chainName || latestImportIdByChain.has(chainName)) {
      return;
    }
    latestImportIdByChain.set(chainName, importBatch.id);
  });

  const targetImportIds = retailer && latestImportIdByChain.has(retailer)
    ? [latestImportIdByChain.get(retailer)!]
    : Array.from(latestImportIdByChain.values());

  if (targetImportIds.length === 0) {
    return codes;
  }

  const { data: entries, error: entriesError } = await supabase
    .from("store_introduction_entries")
    .select("store_code, store_name, is_introduced, import_id")
    .eq("client_id", clientId)
    .eq("is_introduced", true)
    .in("import_id", targetImportIds);

  if (entriesError || !entries?.length) {
    return codes;
  }

  const scopedLocations = hasOfficialChainStoreMaster(retailer)
    ? storeLocations.filter(
        (location) =>
          location.storeCode && belongsToStoreLocationChain(location, retailer),
      )
    : storeLocations;
  const lookup = buildStoreLocationLookup(
    (scopedLocations.length >= 5 ? scopedLocations : storeLocations).map((location) => ({
      storeCode: location.storeCode,
      storeName: location.storeName,
      postalCode: location.postalCode,
      address: location.address,
      tel: location.tel,
    })),
  );

  entries.forEach((entry) => {
    const matched = resolveStoreLocationMatch(
      {
        storeCode: entry.store_code ?? "",
        storeName: entry.store_name ?? "",
        postalCode: "",
        address: "",
      },
      lookup,
    );

    if (matched?.storeCode) {
      codes.add(matched.storeCode);
    }

    const rawCode = (entry.store_code ?? "").trim();
    if (
      rawCode.startsWith("hands-") ||
      rawCode.startsWith("loft-") ||
      rawCode.startsWith("ainz-") ||
      rawCode.startsWith("atcosme-")
    ) {
      codes.add(rawCode);
    }
  });

  return codes;
}

function mapSelloutImport(row: {
  id: string;
  client_id: string;
  file_name: string;
  file_storage_path?: string | null;
  profile_key: string;
  retailer: string;
  layout_type: SelloutImport["layoutType"];
  period_start: string | null;
  period_end: string | null;
  imported_at: string;
  entry_count: number;
  store_count: number;
  total_qty: number;
  total_amount: number | string;
}): SelloutImport {
  return {
    id: row.id,
    clientId: row.client_id,
    fileName: row.file_name,
    fileStoragePath: row.file_storage_path || undefined,
    profileKey: row.profile_key,
    retailer: row.retailer,
    layoutType: row.layout_type,
    periodStart: row.period_start ?? "",
    periodEnd: row.period_end ?? "",
    importedAt: row.imported_at,
    entryCount: row.entry_count,
    storeCount: row.store_count,
    totalQty: row.total_qty,
    totalAmount: Number(row.total_amount),
  };
}

function mapSelloutEntry(row: {
  id: string;
  import_id: string;
  client_id: string;
  period_start: string | null;
  period_end: string | null;
  retailer: string;
  store_code: string;
  store_name: string;
  matched_store_code: string;
  matched_store_name: string;
  jan: string;
  product_name: string;
  qty: number;
  amount: number | string;
  stock: number | null;
}): SelloutEntry {
  return {
    id: row.id,
    importId: row.import_id,
    clientId: row.client_id,
    periodStart: row.period_start ?? "",
    periodEnd: row.period_end ?? "",
    retailer: row.retailer,
    storeCode: row.store_code,
    storeName: row.store_name,
    matchedStoreCode: row.matched_store_code,
    matchedStoreName: row.matched_store_name,
    jan: row.jan,
    productName: row.product_name,
    qty: row.qty,
    amount: Number(row.amount),
    stock: row.stock,
  };
}

type UploadSelloutFileResult =
  | { ok: true; path: string }
  | { ok: false; message: string };

export type CreateSelloutFileDownloadUrlResult =
  | { ok: true; url: string }
  | { ok: false; message: string };

async function uploadSelloutFileToStorage(
  clientId: string,
  file: File,
  fileBuffer: ArrayBuffer,
): Promise<UploadSelloutFileResult> {
  const supabase = createServerSupabaseClient();
  const fileName = sanitizeSelloutStorageFileName(file.name);
  const path = `${clientId}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${fileName}`;
  const contentType = resolveSelloutContentType(file);

  // リクエスト由来の File をそのまま渡すと multipart で再送され、Vercel 上で失敗することがある。
  // 読み込み済みのバイト列を生のボディとして送る。
  const { error } = await supabase.storage.from("sellout-files").upload(path, fileBuffer, {
    contentType,
    upsert: false,
  });

  if (error) {
    const status = "statusCode" in error ? ` (status ${String(error.statusCode)})` : "";
    return {
      ok: false,
      message: `セルアウトExcelのStorage保存に失敗しました: ${error.message}${status}`,
    };
  }

  return { ok: true, path };
}

export async function createSelloutFileDownloadUrl(
  path: string,
): Promise<CreateSelloutFileDownloadUrlResult> {
  if (!path) {
    return {
      ok: false,
      message: "セルアウトファイルの保存パスがありません。",
    };
  }

  if (!hasSupabaseServerEnv()) {
    return {
      ok: false,
      message: "Supabase環境変数が未設定のため、セルアウトファイルをダウンロードできません。",
    };
  }

  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase.storage
    .from("sellout-files")
    .createSignedUrl(path, 60 * 10);

  if (error || !data?.signedUrl) {
    return {
      ok: false,
      message: `セルアウトファイルのダウンロードURL作成に失敗しました: ${error?.message ?? "URLが取得できませんでした。"}`,
    };
  }

  return {
    ok: true,
    url: data.signedUrl,
  };
}

function sanitizeSelloutStorageFileName(fileName: string) {
  const normalized = fileName
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

  return normalized || "sellout.xlsx";
}

function resolveSelloutContentType(file: File) {
  if (file.type) {
    return file.type;
  }

  const lower = file.name.toLowerCase();
  if (lower.endsWith(".xlsm")) {
    return "application/vnd.ms-excel.sheet.macroEnabled.12";
  }
  if (lower.endsWith(".xls")) {
    return "application/vnd.ms-excel";
  }

  return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
}
