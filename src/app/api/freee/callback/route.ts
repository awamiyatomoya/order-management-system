import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { requestFreeeToken, saveFreeeTokens } from "@/lib/freee/client";
import { getFreeeConfig, missingFreeeVariables } from "@/lib/freee/config";
import { getCurrentAuthUser } from "@/lib/supabase/auth-actions";
import { createServerSupabaseClient } from "@/lib/supabase/server";

// freeeの認可画面から戻ってきたときの処理。認可コードをトークンに引き換えて保存する。

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATE_COOKIE = "oms-freee-oauth-state";

function finish(request: Request, result: string, authorizedCompanyId?: number) {
  const url = new URL("/billing", request.url);

  url.searchParams.set("freee", result);

  // 別の事業所で認可されたときは、その事業所のIDを画面に出せるように渡す（設定の見直しに使う）。
  if (authorizedCompanyId && Number.isSafeInteger(authorizedCompanyId)) {
    url.searchParams.set("company", String(authorizedCompanyId));
  }

  const response = NextResponse.redirect(url);

  response.cookies.set(STATE_COOKIE, "", { maxAge: 0, path: "/api/freee" });

  return response;
}

function sameState(expected: string, actual: string) {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);

  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const user = await getCurrentAuthUser();

  if (!user) {
    return NextResponse.redirect(new URL("/login?next=/billing", request.url));
  }

  if (!user.isAdmin) {
    return finish(request, "forbidden");
  }

  if (missingFreeeVariables().length > 0) {
    return finish(request, "not-configured");
  }

  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  const state = params.get("state");
  const expectedState = (await cookies()).get(STATE_COOKIE)?.value;

  if (!code || !state || !expectedState || !sameState(expectedState, state)) {
    return finish(request, "invalid-state");
  }

  try {
    const config = getFreeeConfig();
    const tokens = await requestFreeeToken(config, { grantType: "authorization_code", code });

    // 設定した事業所とは別の事業所で認可された場合は、保存しない（誤って別の事業所に帳票を作らないため）。
    if (Number(tokens.company_id) !== config.companyId) {
      return finish(request, "wrong-company", Number(tokens.company_id));
    }

    await saveFreeeTokens(createServerSupabaseClient(), config, tokens, {
      connectedByName: user.displayName,
    });

    return finish(request, "connected");
  } catch (error) {
    console.error("freee callback failed:", error instanceof Error ? error.message : error);

    return finish(request, "failed");
  }
}
