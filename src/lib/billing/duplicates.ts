import { addMonths } from "@/lib/business-days";

// 手で作った帳票との二重作成を見つける（純粋な判断だけ。freeeにもDBにも触らない）。
//
// アプリが作った帳票は、社内メモの印（oms:…）で見分けられる。印の無い帳票は、人がfreeeの画面で
// 作ったもの。同じ取引先に、対象月のあたりの日付でそういう帳票があれば、同じ月の請求を人が先に
// 作っているかもしれないので、アプリは作成を止めて人に確かめてもらう。

/** アプリが作った帳票の社内メモは、必ずこの文字で始まる。 */
const APP_MARKER_PREFIX = "oms:";

/** freeeで見つかった、二重かもしれない帳票。 */
export type SuspectedDuplicate = {
  id: number;
  number: string;
  /** 請求日・発注日（YYYY-MM-DD）。 */
  date: string;
  totalAmount: number;
  url: string;
  /** これから作る帳票と合計金額が同じ（二重の可能性が高い）。 */
  sameAmount: boolean;
};

export type ExistingDocument = {
  id: number;
  number: string;
  documentDate: string;
  totalAmount: number;
  reportUrl: string;
  memo: string;
};

/**
 * 対象月の帳票を人が作るとしたら、どの日付の範囲に入るか。
 * 手で作った帳票の日付は、対象月の月末のことも、翌月の初めのこともある。
 * 前の月の分（当月の初めの日付）を拾わないよう、対象月の21日から翌月20日までにしている。
 * 日付を例外的に指定した帳票は、その日付も範囲に入れる（同じ印の帳票を探すため）。
 */
export function duplicateSearchWindow(month: string, documentDate: string) {
  const from = `${month}-21`;
  const to = `${addMonths(month, 1)}-20`;

  return {
    from: documentDate < from ? documentDate : from,
    to: documentDate > to ? documentDate : to,
  };
}

/** freeeの帳票の一覧から、人が作ったと思われるもの（アプリの印が無いもの）を、金額が同じものを先にして返す。 */
export function findSuspectedDuplicates(candidates: ExistingDocument[], totalAmount: number): SuspectedDuplicate[] {
  return candidates
    .filter((candidate) => !candidate.memo.startsWith(APP_MARKER_PREFIX))
    .map((candidate) => ({
      id: candidate.id,
      number: candidate.number,
      date: candidate.documentDate,
      totalAmount: candidate.totalAmount,
      url: candidate.reportUrl,
      sameAmount: candidate.totalAmount === totalAmount,
    }))
    .sort((a, b) => Number(b.sameAmount) - Number(a.sameAmount) || a.date.localeCompare(b.date));
}

/** 作成を止めた理由の文面。 */
export function describeSuspectedDuplicates(duplicates: SuspectedDuplicate[]) {
  const list = duplicates
    .map(
      (duplicate) =>
        `${duplicate.number || "番号なし"}・${duplicate.date}・¥${duplicate.totalAmount.toLocaleString("ja-JP")}`,
    )
    .join("、");

  return duplicates.some((duplicate) => duplicate.sameAmount)
    ? `同じ取引先・同じ金額の帳票がfreeeにあります（${list}）。手で作った帳票と二重になる可能性が高いため、作成を止めました。`
    : `同じ取引先の帳票がfreeeにあります（${list}）。手で作った帳票と二重にならないか確かめるため、作成を止めました。`;
}

/** DBに保存した値を、二重かもしれない帳票の一覧として読む。形が違うものは捨てる。 */
export function parseSuspectedDuplicates(value: unknown): SuspectedDuplicate[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") {
      return [];
    }

    const record = entry as Record<string, unknown>;

    return [
      {
        id: Number(record.id),
        number: String(record.number ?? ""),
        date: String(record.date ?? ""),
        totalAmount: Number(record.totalAmount ?? 0),
        url: String(record.url ?? ""),
        sameAmount: record.sameAmount === true,
      },
    ];
  });
}
