import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { FREEE_AUTHORIZE_URL, getFreeeConfig, missingFreeeVariables } from "@/lib/freee/config";
import { getCurrentAuthUser } from "@/lib/supabase/auth-actions";

// freeeへの接続を始める。管理者だけが実行でき、freeeの認可画面へ移動する。
// /api/* は認証ゲートの対象外なので、このルートの中でログインと管理者かどうかを確認する。

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATE_COOKIE = "oms-freee-oauth-state";

function backToSettings(request: Request, message: string) {
  const url = new URL("/billing", request.url);

  url.searchParams.set("freee", message);

  return NextResponse.redirect(url);
}

export async function GET(request: Request) {
  const user = await getCurrentAuthUser();

  if (!user) {
    return NextResponse.redirect(new URL("/login?next=/billing", request.url));
  }

  if (!user.isAdmin) {
    return backToSettings(request, "forbidden");
  }

  if (missingFreeeVariables().length > 0) {
    return backToSettings(request, "not-configured");
  }

  const config = getFreeeConfig();
  const state = randomBytes(32).toString("base64url");
  const authorizeUrl = new URL(FREEE_AUTHORIZE_URL);

  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", config.clientId);
  authorizeUrl.searchParams.set("redirect_uri", config.redirectUri);
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("prompt", "select_company");

  const response = NextResponse.redirect(authorizeUrl);

  // 戻ってきたときに、この画面から始めた接続かどうかを確かめるための合言葉。
  response.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: new URL(request.url).protocol === "https:",
    sameSite: "lax",
    maxAge: 10 * 60,
    path: "/api/freee",
  });

  return response;
}
