import { addMonths, lastDayOfMonth } from "@/lib/business-days";

// 入金期日の計算。締めは月末固定で、「何か月後の何日」を取引先ごとに設定する。
// 日に 31 を指定すると、その月の末日になる（2月なら28日か29日）。

export type PaymentTerms = {
  /** 締めの月から数えて何か月後か。翌月なら 1、当月なら 0。 */
  monthOffset: number;
  /** 何日か（1〜31）。その月に無い日は末日に寄せる。 */
  day: number;
};

export function isValidPaymentTerms(terms: PaymentTerms) {
  return (
    Number.isInteger(terms.monthOffset) &&
    terms.monthOffset >= 0 &&
    terms.monthOffset <= 12 &&
    Number.isInteger(terms.day) &&
    terms.day >= 1 &&
    terms.day <= 31
  );
}

/** 対象月（YYYY-MM）の請求に対する入金期日（YYYY-MM-DD）。 */
export function calculatePaymentDate(month: string, terms: PaymentTerms) {
  if (!isValidPaymentTerms(terms)) {
    throw new Error("入金期日の設定が正しくありません。");
  }

  const targetMonth = addMonths(month, terms.monthOffset);
  const lastDay = Number(lastDayOfMonth(targetMonth).slice(8, 10));
  const day = Math.min(terms.day, lastDay);

  return `${targetMonth}-${String(day).padStart(2, "0")}`;
}

/** 設定内容を「翌月末」「翌々月20日」のような表示にする。 */
export function formatPaymentTerms(terms: PaymentTerms) {
  const monthLabel =
    terms.monthOffset === 0
      ? "当月"
      : terms.monthOffset === 1
        ? "翌月"
        : terms.monthOffset === 2
          ? "翌々月"
          : `${terms.monthOffset}か月後の`;

  return terms.day >= 31 ? `${monthLabel}末` : `${monthLabel}${terms.day}日`;
}
