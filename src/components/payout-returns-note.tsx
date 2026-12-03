"use client";

import { useEffect, useState } from "react";
import type { ClientMonthSummary } from "@/lib/monthly-billing";
import { readClientMonthReturnSummary } from "@/lib/supabase/billing-actions";

// 振り込み管理の画面に、その月の返品と、返品を引いた後の金額を出す。
// 画面の既存の数字（発送済み受注だけの集計）は変えず、返品がある月にだけ補足として表示する。

function formatYen(amount: number) {
  return `${amount.toLocaleString("ja-JP")}円`;
}

export function PayoutReturnsNote({ clientId, month }: { clientId: string; month: string }) {
  const [loaded, setLoaded] = useState<{ key: string; summary: ClientMonthSummary | null } | null>(null);
  const key = `${clientId}:${month}`;

  useEffect(() => {
    if (!clientId || !/^\d{4}-\d{2}$/.test(month)) {
      return;
    }

    let cancelled = false;

    async function load() {
      const result = await readClientMonthReturnSummary(clientId, month);

      if (!cancelled) {
        setLoaded({ key: `${clientId}:${month}`, summary: result.ok ? result.data : null });
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [clientId, month]);

  // 別のメーカーや月に切り替えた直後は、前の結果を出さない。
  const summary = loaded?.key === key ? loaded.summary : null;

  if (!summary || summary.returnsWholesale === 0) {
    return null;
  }

  return (
    <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      この月は返品が {formatYen(summary.returnsWholesale)}（下代）あります。上の金額には返品を含めていません。
      返品を引いた後は、FBP手数料 {formatYen(summary.feeTotal)}、メーカーへの発注額 {formatYen(summary.payoutTotal)} です。
      内訳は「請求・発注」で確認できます。
    </p>
  );
}
