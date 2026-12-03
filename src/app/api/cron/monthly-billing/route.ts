import { timingSafeEqual } from "node:crypto";
import { addMonths, jstToday, resolveAutoRunMonth } from "@/lib/business-days";
import { findDriftedDocuments } from "@/lib/billing/drift";
import { syncBillingMonth } from "@/lib/billing/sync";
import { formatSyncSummaryForSlack } from "@/lib/billing/sync-report";
import { getFreeeAccessToken } from "@/lib/freee/client";
import { missingFreeeVariables } from "@/lib/freee/config";
import { notifySlack } from "@/lib/slack";
import { createServerSupabaseClient } from "@/lib/supabase/server";

// 定期実行（Vercel Cron）から呼ばれる。毎日動き、その日が月の最終営業日以降で、
// その月の自動作成がまだ終わっていなければ、自動作成が有効な宛先の帳票をfreeeに作る。
//
// - /api/* は認証ゲートの対象外なので、合言葉（CRON_SECRET）で呼び出し元を確かめる。
// - 1回の実行時間に上限があるので、時間が来たら打ち切る。同じ日に数回呼ばれ、続きから処理する。
// - ?task=daily が付いた1日1回の呼び出しでは、freeeの接続が生きているかの確認と、
//   作成済みの帳票の中身が後から変わっていないかの確認も行う。

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const TIME_BUDGET_MS = 45_000;
const DRIFT_CHECK_MONTHS = 3;

const KIND_LABELS = {
  wholesaler_invoice: "請求書",
  maker_purchase_order: "発注書",
  minimum_fee_invoice: "最低手数料の差額請求",
} as const;

function isAuthorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();

  // 合言葉が未設定のときは、誰も通さない。
  if (!secret) {
    return false;
  }

  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");

  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return Response.json({ ok: false, message: "unauthorized" }, { status: 401 });
  }

  if (missingFreeeVariables().length > 0) {
    return Response.json({ ok: true, skipped: "freee連携の環境変数が未設定です。" });
  }

  const startedAt = Date.now();
  const deadlineMs = startedAt + TIME_BUDGET_MS;
  const supabase = createServerSupabaseClient();
  const isDailyTask = new URL(request.url).searchParams.get("task") === "daily";
  const today = jstToday();
  const report: Record<string, unknown> = { today };

  try {
    const { data: holidayRows, error: holidayError } = await supabase
      .from("company_holidays")
      .select("holiday_date");

    if (holidayError) {
      throw new Error(`休業日を読めませんでした: ${holidayError.message}`);
    }

    const holidays = ((holidayRows ?? []) as { holiday_date: string }[]).map((row) => row.holiday_date);

    // まだ一度もfreeeに接続していない間は、何もしない（接続前から毎日通知が出ないように）。
    const { data: connection, error: connectionError } = await supabase
      .from("freee_connections")
      .select("company_id")
      .eq("company_id", Number(process.env.FREEE_COMPANY_ID))
      .maybeSingle();

    if (connectionError) {
      throw new Error(`freeeの接続情報を読めませんでした: ${connectionError.message}`);
    }

    if (!connection) {
      return Response.json({ ok: true, ...report, skipped: "freeeにまだ接続していません。" });
    }

    // freeeの接続が生きているかを毎日確かめる。切れていれば、月末より前に気づけるよう知らせる。
    try {
      await getFreeeAccessToken(supabase);
    } catch (error) {
      report.connection = errorMessage(error);

      if (isDailyTask) {
        await notifySlack(`<!channel> ❌ 【月次請求・発注】freeeに接続できません。${errorMessage(error)}`);
      }

      return Response.json({ ok: true, ...report });
    }

    const month = resolveAutoRunMonth(today, holidays);

    report.month = month;

    if (month) {
      const { data: finished, error: runError } = await supabase
        .from("billing_runs")
        .select("id")
        .eq("month", month)
        .eq("trigger_type", "auto")
        .eq("status", "completed")
        .limit(1);

      if (runError) {
        throw new Error(`実行記録を読めませんでした: ${runError.message}`);
      }

      if (!finished || finished.length === 0) {
        const { data: run } = await supabase
          .from("billing_runs")
          .insert({ month, trigger_type: "auto", actor_name: "自動実行" })
          .select("id")
          .single();
        const summary = await syncBillingMonth(supabase, month, {
          actorName: "自動実行",
          onlyAutoEnabled: true,
          deadlineMs,
        });
        const unfinished =
          summary.remaining > 0 ||
          summary.outcomes.some((outcome) => ["failed", "skipped_busy"].includes(outcome.action));

        if (run?.id) {
          await supabase
            .from("billing_runs")
            .update({
              status: unfinished ? "partial" : "completed",
              finished_at: new Date().toISOString(),
              summary: { outcomes: summary.outcomes, remaining: summary.remaining },
            })
            .eq("id", run.id);
        }

        const slackText = formatSyncSummaryForSlack(summary, { trigger: "auto" });

        if (slackText) {
          await notifySlack(slackText);
        }

        report.sync = {
          outcomes: summary.outcomes.length,
          remaining: summary.remaining,
          status: unfinished ? "partial" : "completed",
        };
      } else {
        report.sync = "この月の自動作成は完了済みです。";
      }
    }

    // 作成済みの過去の帳票の中身が後から変わっていないかを確かめる（1日1回）。作り直しは人が画面から行う。
    if (isDailyTask && Date.now() < deadlineMs) {
      const currentMonth = today.slice(0, 7);
      const drifted = [];

      for (let offset = 0; offset <= DRIFT_CHECK_MONTHS && Date.now() < deadlineMs; offset += 1) {
        const target = addMonths(currentMonth, -offset);

        // 今まさに自動作成している月は、上の処理で更新されるので対象にしない。
        if (target === month) {
          continue;
        }

        drifted.push(...(await findDriftedDocuments(supabase, target)));
      }

      report.drifted = drifted.length;

      if (drifted.length > 0) {
        await notifySlack(
          [
            "<!channel> ⚠️ 【月次請求・発注】freeeに作成済みの帳票で、あとから内容が変わったものがあります。",
            ...drifted.map(
              (document) =>
                `・${document.month}｜${KIND_LABELS[document.kind]}｜${document.partnerName}${document.freeeNumber ? `（${document.freeeNumber}）` : ""}${
                  document.noLongerNeeded
                    ? "：今の計算では不要になっています"
                    : document.nowBlocked
                      ? "：今の計算では作成を止める状態です"
                      : ""
                }`,
            ),
            "※「請求・発注」の画面で内容を確認し、必要なら「freeeに作成・更新する」で作り直してください。",
          ].join("\n"),
        );
      }
    }

    return Response.json({ ok: true, ...report, elapsedMs: Date.now() - startedAt });
  } catch (error) {
    const message = errorMessage(error);

    await notifySlack(`<!channel> ❌ 【月次請求・発注】自動実行でエラーが出ました。\n${message.slice(0, 800)}`);

    return Response.json({ ok: false, message }, { status: 500 });
  }
}
