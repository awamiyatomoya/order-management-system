// freee請求書が帳票の金額を計算するときの丸めを、アプリ側で再現するための関数。
// 金額は浮動小数の誤差を避けるため、単価を1/1000円（ミリ円）の整数で扱う。
//
// 注意: マイナスの行金額・税額をfreeeが「0に近づける」のか「小さい方へ丸める」のかは
// 公式の仕様に記載がなく、テスト事業所での実測がまだ済んでいない。ここでは0に近づける
// （絶対値を切り捨てる）と仮定している。帳票の作成後はfreeeが返す金額と必ず照合するので、
// 仮定が違っていれば作成時に検知できる。

export type LineAmountFraction = "omit" | "round_up" | "round";

/** n / d を整数で割り、端数を四捨五入する（ちょうど半分は大きい方へ。Math.round と同じ向き）。 */
export function divideRoundHalfUp(numerator: number, denominator: number) {
  assertSafeInteger(numerator);
  assertSafeInteger(denominator);

  const { quotient, remainder } = floorDivide(numerator, denominator);

  return remainder * 2 >= denominator ? quotient + 1 : quotient;
}

/** n / d を整数で割り、小さい方（マイナス無限大の方向）へ切り捨てる。 */
export function floorDivide(numerator: number, denominator: number) {
  assertSafeInteger(numerator);
  assertSafeInteger(denominator);

  if (denominator <= 0) {
    throw new Error("割る数は正の整数にしてください。");
  }

  let quotient = Math.floor(numerator / denominator);
  let remainder = numerator - quotient * denominator;

  // 大きな数の割り算で商が1ずれた場合に備えて、余りが 0 以上 d 未満になるよう直す。
  while (remainder < 0) {
    quotient -= 1;
    remainder += denominator;
  }
  while (remainder >= denominator) {
    quotient += 1;
    remainder -= denominator;
  }

  return { quotient, remainder };
}

/** 円の金額（小数2桁まで）を 1/100 円の整数にする。 */
export function yenToCents(value: number) {
  return Math.round(value * 100);
}

/** 率（0.08 など、小数4桁まで）を 1/10000 の整数にする。 */
export function rateToBasisPoints(value: number) {
  return Math.round(value * 10000);
}

/** ミリ円の単価を、freee APIに渡す文字列（小数3桁まで、末尾の0は省く）にする。 */
export function formatUnitPriceMilli(unitPriceMilli: number) {
  assertSafeInteger(unitPriceMilli);

  const sign = unitPriceMilli < 0 ? "-" : "";
  const absolute = Math.abs(unitPriceMilli);
  const whole = Math.floor(absolute / 1000);
  const fraction = String(absolute % 1000).padStart(3, "0").replace(/0+$/, "");

  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

/** 数量 × 単価（ミリ円）の行金額を、freeeの「金額端数の計算方法」に合わせて円にする。 */
export function predictFreeeLineAmount(
  qty: number,
  unitPriceMilli: number,
  fraction: LineAmountFraction = "omit",
) {
  assertSafeInteger(qty);
  assertSafeInteger(unitPriceMilli);

  const amountMilli = qty * unitPriceMilli;

  assertSafeInteger(amountMilli);

  const sign = amountMilli < 0 ? -1 : 1;
  const absolute = Math.abs(amountMilli);
  const { quotient, remainder } = floorDivide(absolute, 1000);

  if (fraction === "round_up") {
    return sign * (remainder > 0 ? quotient + 1 : quotient);
  }

  if (fraction === "round") {
    return sign * (remainder * 2 >= 1000 ? quotient + 1 : quotient);
  }

  return sign * quotient;
}

/** 税抜金額の合計に税率（%）を掛けた消費税を、端数切り捨てで求める。 */
export function predictFreeeTaxAmount(amountExcludingTax: number, taxRatePercent: number) {
  assertSafeInteger(amountExcludingTax);
  assertSafeInteger(taxRatePercent);

  const sign = amountExcludingTax < 0 ? -1 : 1;
  const { quotient } = floorDivide(Math.abs(amountExcludingTax) * taxRatePercent, 100);

  return sign * quotient;
}

function assertSafeInteger(value: number) {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`整数で扱えない金額です: ${value}`);
  }
}
