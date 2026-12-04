import { randomUUID } from "node:crypto";
import {
  FREEE_ACCOUNTING_API_BASE,
  FREEE_INVOICE_API_BASE,
  FREEE_TOKEN_URL,
  getFreeeConfig,
  type FreeeConfig,
} from "@/lib/freee/config";
import { decryptSecret, encryptSecret } from "@/lib/freee/crypto";
import type { FreeeDocumentEndpoint } from "@/lib/freee-payloads";
import type { createServerSupabaseClient } from "@/lib/supabase/server";

// freee請求書APIの呼び出し（サーバー専用）。
//
// - アクセストークンは6時間で切れ、更新用トークンは1回使い切り。2つの処理が同時に更新すると
//   片方のトークンが無効になるので、DBの行に短時間の「更新中」の印を付けて、1つの処理だけが更新する。
// - freeeは1分あたり30回までしか呼べないので、呼び出しの間隔を空ける。
// - 作成・更新・取消は、環境変数 FREEE_WRITE_ENABLED が true のときだけ行う
//   （手元の開発環境から誤って本番のfreeeに帳票を作らないため）。

type SupabaseClient = ReturnType<typeof createServerSupabaseClient>;

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REFRESH_LOCK_MS = 30 * 1000;
const MIN_REQUEST_INTERVAL_MS = 2200;

export class FreeeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "FreeeApiError";
  }
}

export class FreeeNotConnectedError extends Error {
  constructor(message = "freeeに接続されていません。「請求・発注」の設定からfreeeに接続してください。") {
    super(message);
    this.name = "FreeeNotConnectedError";
  }
}

export type FreeeTokenResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  company_id?: number | string;
};

export type FreeeDocument = {
  id: number;
  number: string;
  reportUrl: string;
  sendingStatus: string;
  cancelStatus: string;
  dealStatus: string;
  paymentStatus: string;
  amountExcludingTax: number;
  amountTax: number;
  totalAmount: number;
  memo: string;
  /** 請求日・発注日（YYYY-MM-DD）。 */
  documentDate: string;
};

type ConnectionRow = {
  company_id: number | string;
  access_token_enc: string;
  refresh_token_enc: string;
  expires_at: string;
  refresh_lock_token: string | null;
  refresh_lock_until: string | null;
};

const CONNECTION_COLUMNS =
  "company_id, access_token_enc, refresh_token_enc, expires_at, refresh_lock_token, refresh_lock_until";

let lastRequestAt = 0;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 認可コードやリフレッシュトークンを、アクセストークンに引き換える。 */
export async function requestFreeeToken(
  config: FreeeConfig,
  grant: { grantType: "authorization_code"; code: string } | { grantType: "refresh_token"; refreshToken: string },
): Promise<FreeeTokenResponse> {
  const body = new URLSearchParams({
    grant_type: grant.grantType,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });

  if (grant.grantType === "authorization_code") {
    body.set("code", grant.code);
    body.set("redirect_uri", config.redirectUri);
  } else {
    body.set("refresh_token", grant.refreshToken);
  }

  const response = await fetch(FREEE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  });
  const text = await response.text();

  if (!response.ok) {
    // 応答にトークンは含まれないが、念のため本文は短く切って出す。
    throw new FreeeApiError(`freeeのトークンを取得できませんでした（HTTP ${response.status}）。`, response.status, text.slice(0, 300));
  }

  const parsed = JSON.parse(text) as FreeeTokenResponse;

  if (!parsed.access_token || !parsed.refresh_token) {
    throw new Error("freeeのトークンの応答を解釈できませんでした。");
  }

  return parsed;
}

/** 取得したトークンを暗号化して保存する。接続し直したときと、更新したときに使う。 */
export async function saveFreeeTokens(
  supabase: SupabaseClient,
  config: FreeeConfig,
  tokens: FreeeTokenResponse,
  options: { connectedByName?: string; lockToken?: string } = {},
) {
  const values = {
    access_token_enc: encryptSecret(tokens.access_token, config.encryptionKey),
    refresh_token_enc: encryptSecret(tokens.refresh_token, config.encryptionKey),
    expires_at: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
    refresh_lock_token: null,
    refresh_lock_until: null,
    last_refreshed_at: new Date().toISOString(),
    last_error: null,
  };

  if (options.lockToken) {
    // 更新の印を自分が持っているときだけ書き込む。
    const { data, error } = await supabase
      .from("freee_connections")
      .update(values)
      .eq("company_id", config.companyId)
      .eq("refresh_lock_token", options.lockToken)
      .select("company_id");

    if (error) {
      throw new Error(`freeeのトークンを保存できませんでした: ${error.message}`);
    }

    if (!data || data.length === 0) {
      throw new Error("freeeのトークンの更新が他の処理と重なりました。もう一度やり直してください。");
    }

    return;
  }

  const { error } = await supabase.from("freee_connections").upsert(
    {
      company_id: config.companyId,
      ...values,
      connected_by_name: options.connectedByName ?? "",
    },
    { onConflict: "company_id" },
  );

  if (error) {
    throw new Error(`freeeのトークンを保存できませんでした: ${error.message}`);
  }
}

async function readConnection(supabase: SupabaseClient, config: FreeeConfig) {
  const { data, error } = await supabase
    .from("freee_connections")
    .select(CONNECTION_COLUMNS)
    .eq("company_id", config.companyId)
    .maybeSingle();

  if (error) {
    throw new Error(`freeeの接続情報を読めませんでした: ${error.message}`);
  }

  return data as ConnectionRow | null;
}

function isFresh(row: ConnectionRow) {
  return new Date(row.expires_at).getTime() - Date.now() > REFRESH_MARGIN_MS;
}

/** 使えるアクセストークンを返す。期限が近ければ更新する。force は401が返ったときの取り直し用。 */
export async function getFreeeAccessToken(
  supabase: SupabaseClient,
  config: FreeeConfig = getFreeeConfig(),
  options: { force?: boolean } = {},
): Promise<string> {
  const row = await readConnection(supabase, config);

  if (!row) {
    throw new FreeeNotConnectedError();
  }

  if (!options.force && isFresh(row)) {
    return decryptSecret(row.access_token_enc, config.encryptionKey);
  }

  // 「更新中」の印を取れた処理だけがfreeeに更新を依頼する。
  const lockToken = randomUUID();
  const now = new Date();
  const { data: locked, error: lockError } = await supabase
    .from("freee_connections")
    .update({
      refresh_lock_token: lockToken,
      refresh_lock_until: new Date(now.getTime() + REFRESH_LOCK_MS).toISOString(),
    })
    .eq("company_id", config.companyId)
    .or(`refresh_lock_until.is.null,refresh_lock_until.lt.${now.toISOString()}`)
    .select(CONNECTION_COLUMNS);

  if (lockError) {
    throw new Error(`freeeのトークンを更新できませんでした: ${lockError.message}`);
  }

  if (!locked || locked.length === 0) {
    // ほかの処理が更新中。終わるのを少し待って、新しいトークンを使う。
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(500);

      const latest = await readConnection(supabase, config);

      if (latest && isFresh(latest) && latest.expires_at !== row.expires_at) {
        return decryptSecret(latest.access_token_enc, config.encryptionKey);
      }
    }

    throw new Error("freeeのトークンの更新が終わりませんでした。少し待ってからやり直してください。");
  }

  const current = locked[0] as ConnectionRow;

  try {
    const tokens = await requestFreeeToken(config, {
      grantType: "refresh_token",
      refreshToken: decryptSecret(current.refresh_token_enc, config.encryptionKey),
    });

    await saveFreeeTokens(supabase, config, tokens, { lockToken });

    return tokens.access_token;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    await supabase
      .from("freee_connections")
      .update({ refresh_lock_token: null, refresh_lock_until: null, last_error: message.slice(0, 500) })
      .eq("company_id", config.companyId)
      .eq("refresh_lock_token", lockToken);

    if (error instanceof FreeeApiError && (error.status === 400 || error.status === 401)) {
      throw new FreeeNotConnectedError(
        "freeeの接続の有効期限が切れています。「請求・発注」の設定からfreeeに接続し直してください。",
      );
    }

    throw error;
  }
}

async function freeeRequest<T>(
  supabase: SupabaseClient,
  config: FreeeConfig,
  method: "GET" | "POST" | "PUT",
  path: string,
  options: { query?: Record<string, string | number>; body?: unknown } = {},
): Promise<T> {
  if (method !== "GET" && !config.writeEnabled) {
    throw new Error(
      "この環境ではfreeeへの書き込みが無効です（環境変数 FREEE_WRITE_ENABLED が true のときだけ作成・更新・取消を行います）。",
    );
  }

  const url = new URL(`${FREEE_INVOICE_API_BASE}${path}`);

  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, String(value));
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await getFreeeAccessToken(supabase, config, { force: attempt > 0 });
    const wait = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();

    if (wait > 0) {
      await sleep(wait);
    }

    lastRequestAt = Date.now();

    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
    });
    const text = await response.text();

    // トークンが無効と言われたら、1回だけ取り直してやり直す。
    if (response.status === 401 && attempt === 0) {
      continue;
    }

    if (!response.ok) {
      throw new FreeeApiError(
        `freeeがエラーを返しました（HTTP ${response.status}）: ${text.slice(0, 400)}`,
        response.status,
        text,
      );
    }

    return (text ? JSON.parse(text) : {}) as T;
  }

  throw new FreeeApiError("freeeの認証に失敗しました。", 401, "");
}

type RawDocument = Record<string, unknown>;

const RESPONSE_KEY: Record<FreeeDocumentEndpoint, { single: string; list: string; number: string }> = {
  invoices: { single: "invoice", list: "invoices", number: "invoice_number" },
  purchase_orders: { single: "purchase_order", list: "purchase_orders", number: "purchase_order_number" },
};

function toFreeeDocument(endpoint: FreeeDocumentEndpoint, raw: RawDocument): FreeeDocument {
  return {
    id: Number(raw.id),
    number: String(raw[RESPONSE_KEY[endpoint].number] ?? ""),
    reportUrl: String(raw.report_url ?? ""),
    sendingStatus: String(raw.sending_status ?? ""),
    cancelStatus: String(raw.cancel_status ?? ""),
    dealStatus: String(raw.deal_status ?? ""),
    paymentStatus: String(raw.payment_status ?? ""),
    amountExcludingTax: Number(raw.amount_excluding_tax ?? 0),
    amountTax: Number(raw.amount_tax ?? 0),
    totalAmount: Number(raw.total_amount ?? 0),
    memo: String(raw.memo ?? ""),
    documentDate: String(raw[endpoint === "invoices" ? "billing_date" : "purchase_order_date"] ?? ""),
  };
}

function unwrap(endpoint: FreeeDocumentEndpoint, response: Record<string, unknown>) {
  const raw = response[RESPONSE_KEY[endpoint].single];

  if (!raw || typeof raw !== "object") {
    throw new Error("freeeの応答に帳票が含まれていませんでした。");
  }

  return toFreeeDocument(endpoint, raw as RawDocument);
}

export function createFreeeApi(supabase: SupabaseClient, config: FreeeConfig = getFreeeConfig()) {
  return {
    config,

    /** 帳票を1件読む。freee側で削除されていれば null。 */
    async getDocument(endpoint: FreeeDocumentEndpoint, id: number): Promise<FreeeDocument | null> {
      try {
        const response = await freeeRequest<Record<string, unknown>>(supabase, config, "GET", `/${endpoint}/${id}`, {
          query: { company_id: config.companyId },
        });

        return unwrap(endpoint, response);
      } catch (error) {
        if (error instanceof FreeeApiError && error.status === 404) {
          return null;
        }

        throw error;
      }
    },

    /** 宛先と日付の範囲で絞って、取消されていない帳票の一覧を読む（二重作成の確認に使う）。 */
    async listDocuments(
      endpoint: FreeeDocumentEndpoint,
      filter: { partnerId: number; from: string; to: string },
    ): Promise<FreeeDocument[]> {
      const dateKey = endpoint === "invoices" ? "billing_date" : "purchase_order_date";
      const documents: FreeeDocument[] = [];

      for (let offset = 0; offset < 1000; offset += 100) {
        const response = await freeeRequest<Record<string, unknown>>(supabase, config, "GET", `/${endpoint}`, {
          query: {
            company_id: config.companyId,
            partner_ids: filter.partnerId,
            cancel_status: "uncanceled",
            [`start_${dateKey}`]: filter.from,
            [`end_${dateKey}`]: filter.to,
            limit: 100,
            offset,
          },
        });
        const page = (response[RESPONSE_KEY[endpoint].list] ?? []) as RawDocument[];

        documents.push(...page.map((raw) => toFreeeDocument(endpoint, raw)));

        if (page.length < 100) {
          break;
        }
      }

      return documents;
    },

    async createDocument(endpoint: FreeeDocumentEndpoint, payload: unknown) {
      return unwrap(endpoint, await freeeRequest(supabase, config, "POST", `/${endpoint}`, { body: payload }));
    },

    async updateDocument(endpoint: FreeeDocumentEndpoint, id: number, payload: unknown) {
      return unwrap(endpoint, await freeeRequest(supabase, config, "PUT", `/${endpoint}/${id}`, { body: payload }));
    },

    async cancelDocument(endpoint: FreeeDocumentEndpoint, id: number) {
      await freeeRequest(supabase, config, "PUT", `/${endpoint}/${id}/cancel`, {
        body: { company_id: config.companyId },
      });
    },
  };
}

export type FreeeApi = ReturnType<typeof createFreeeApi>;

export type FreeePartner = { id: number; name: string };

/**
 * freeeの取引先の一覧（会計API、読み取りだけ）。設定画面で、宛先を番号ではなく名前で選ぶために使う。
 * 100件ずつ読み、多くても2,000件で打ち切る。
 */
export async function listFreeePartners(
  supabase: SupabaseClient,
  config: FreeeConfig = getFreeeConfig(),
): Promise<FreeePartner[]> {
  const partners: FreeePartner[] = [];

  for (let offset = 0; offset < 2000; offset += 100) {
    const url = new URL(`${FREEE_ACCOUNTING_API_BASE}/partners`);

    url.searchParams.set("company_id", String(config.companyId));
    url.searchParams.set("limit", "100");
    url.searchParams.set("offset", String(offset));

    let page: { id?: unknown; name?: unknown }[] | null = null;

    for (let attempt = 0; attempt < 2 && page === null; attempt += 1) {
      const token = await getFreeeAccessToken(supabase, config, { force: attempt > 0 });
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        cache: "no-store",
      });

      // トークンが無効と言われたら、1回だけ取り直してやり直す。
      if (response.status === 401 && attempt === 0) {
        continue;
      }

      const text = await response.text();

      if (!response.ok) {
        throw new FreeeApiError(
          `freeeの取引先を読めませんでした（HTTP ${response.status}）: ${text.slice(0, 200)}`,
          response.status,
          text,
        );
      }

      page = ((text ? JSON.parse(text) : {}) as { partners?: { id?: unknown; name?: unknown }[] }).partners ?? [];
    }

    if (page === null) {
      throw new FreeeApiError("freeeの認証に失敗しました。", 401, "");
    }

    for (const partner of page) {
      const id = Number(partner.id);

      if (Number.isSafeInteger(id) && id > 0) {
        partners.push({ id, name: String(partner.name ?? "") });
      }
    }

    if (page.length < 100) {
      break;
    }
  }

  return partners.sort((a, b) => a.name.localeCompare(b.name, "ja"));
}
