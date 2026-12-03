import { addDays } from "@/lib/business-days";

// 返品伝票の読み取りと検算。DBにもOCRにも触らない純粋な処理だけを置く。
//
// OCRは罫線を数字の「1」と読んだり、マイナス記号を落としたりする。そこで、読めた数字の中から
// 「数量 × 単価 ＝ 金額」が成り立つ組を探して採用する。成り立つ組が見つからない行は空欄にして、
// 人が原本を見ながら入力する。登録の前には、手入力でも自動読取でも同じ検算を必ず通す。

export type ReturnDraftLine = {
  jan: string;
  /** 返品された数（正の数）。 */
  qty: number | null;
  unitPrice: number | null;
  /** 伝票に書かれた金額（正の数）。検算に使う。空なら数量×単価で補う。 */
  amount: number | null;
  /** 同じJANが複数メーカーにあるとき、人が選んだメーカー。 */
  clientId: string | null;
};

export type ReturnDraft = {
  slipNo: string;
  slipDate: string;
  lines: ReturnDraftLine[];
};

/** JANから引いた商品マスタの候補（メーカーごとに1件）。 */
export type ReturnProductCandidate = {
  clientId: string;
  clientName: string;
  productName: string;
  wholesalePrice: number;
  retailPrice: number | null;
  taxRate: number;
  fbpFeeRate: number;
};

export type CheckedReturnLine = {
  jan: string;
  qty: number;
  unitPrice: number;
  amount: number;
  product: ReturnProductCandidate;
};

export type ReturnDraftCheck = {
  /** 1件でもあれば登録できない。 */
  errors: string[];
  /** 登録はできるが、原本と見比べてほしい点。 */
  warnings: string[];
  /** エラーが無いときだけ入る、登録用に確定した明細。 */
  lines: CheckedReturnLine[];
};

/** JAN（13桁・8桁）のチェックデジットが正しいか。 */
export function isValidJan(jan: string) {
  if (!/^(\d{8}|\d{13})$/.test(jan)) {
    return false;
  }

  const digits = [...jan].map(Number);
  const checkDigit = digits.pop() ?? 0;
  // 右端（チェックデジットの隣）から数えて奇数番目に3を掛ける。
  const sum = digits.reverse().reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);

  return (10 - (sum % 10)) % 10 === checkDigit;
}

/** YYYY-MM-DD として実在する日付か。 */
export function isValidDateString(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);

  if (!match) {
    return false;
  }

  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));

  return date.toISOString().slice(0, 10) === value;
}

/**
 * 返品の下書きを検算する。手入力でも自動読取でも、登録の前に必ずこれを通す。
 * candidatesByJan には、JANごとの商品マスタの候補を渡す。today は日本時間の今日（YYYY-MM-DD）。
 */
export function checkReturnDraft(
  draft: ReturnDraft,
  candidatesByJan: Map<string, ReturnProductCandidate[]>,
  today: string,
): ReturnDraftCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const lines: CheckedReturnLine[] = [];

  if (!draft.slipNo.trim()) {
    errors.push("伝票番号を入力してください。");
  }

  if (!isValidDateString(draft.slipDate)) {
    errors.push("伝票の日付を入力してください。");
  } else if (draft.slipDate > today) {
    errors.push(`伝票の日付（${draft.slipDate}）が今日より後になっています。`);
  } else if (draft.slipDate < addDays(today, -180)) {
    warnings.push(`伝票の日付（${draft.slipDate}）が半年以上前です。年の読み違いが無いか確認してください。`);
  }

  if (draft.lines.length === 0) {
    errors.push("明細を1行以上入力してください。");
  }

  draft.lines.forEach((line, index) => {
    const label = `${index + 1}行目`;
    const jan = line.jan.trim();

    if (!isValidJan(jan)) {
      errors.push(`${label}: JAN「${jan || "（空欄）"}」の桁数またはチェックデジットが正しくありません。`);
      return;
    }

    if (line.qty === null || !Number.isInteger(line.qty) || line.qty <= 0) {
      errors.push(`${label}: 数量は1以上の整数で入力してください（返品された数を正の数で）。`);
      return;
    }

    if (line.unitPrice === null || !Number.isFinite(line.unitPrice) || line.unitPrice < 0) {
      errors.push(`${label}: 単価を入力してください。`);
      return;
    }

    // 単価は小数2桁まで。金額は円未満を切り捨てる（売上の下代金額と同じ扱い）。
    const unitCents = Math.round(line.unitPrice * 100);

    if (Math.abs(line.unitPrice * 100 - unitCents) > 1e-6) {
      errors.push(`${label}: 単価は小数2桁までで入力してください。`);
      return;
    }

    const expectedAmount = Math.floor((unitCents * line.qty) / 100);

    if (line.amount !== null && line.amount !== expectedAmount) {
      errors.push(
        `${label}: 数量×単価（${line.qty}×${line.unitPrice}＝${expectedAmount.toLocaleString("ja-JP")}）が、伝票の金額（${line.amount.toLocaleString("ja-JP")}）と合いません。`,
      );
      return;
    }

    const candidates = candidatesByJan.get(jan) ?? [];

    if (candidates.length === 0) {
      errors.push(`${label}: JAN ${jan} が商品マスタにありません。先に商品を登録してください。`);
      return;
    }

    const product =
      candidates.length === 1
        ? candidates[0]
        : candidates.find((candidate) => candidate.clientId === line.clientId);

    if (!product) {
      errors.push(
        `${label}: JAN ${jan} は複数のメーカー（${candidates.map((candidate) => candidate.clientName).join("、")}）に登録されています。どのメーカーの返品か選んでください。`,
      );
      return;
    }

    if (product.retailPrice === null || product.retailPrice <= 0) {
      errors.push(
        `${label}: 「${product.productName}」の上代が商品マスタに無いため、手数料を計算できません。商品マスタを確認してください。`,
      );
      return;
    }

    if (Math.round(product.wholesalePrice * 100) !== unitCents) {
      warnings.push(
        `${label}: 伝票の単価（${line.unitPrice}円）が、商品マスタの仕切価格（${product.wholesalePrice}円）と違います。`,
      );
    }

    lines.push({ jan, qty: line.qty, unitPrice: line.unitPrice, amount: expectedAmount, product });
  });

  return { errors, warnings, lines: errors.length === 0 ? lines : [] };
}

export type ParsedReturnSlip = {
  slipNo: string;
  slipDate: string;
  lines: { jan: string; qty: number | null; unitPrice: number | null; amount: number | null }[];
  /** 読み取れなかった項目など、人に確認してほしい点。 */
  notes: string[];
};

/** 読み取りAPI（/api/parse-return-slip）が返す、1ページ分の結果。 */
export type ParsedReturnSlipPage = {
  page: number;
  text: string;
  parsed: ParsedReturnSlip;
};

export type ParseReturnSlipResponse =
  | {
      ok: true;
      storagePath: string;
      fileName: string;
      totalPages: number;
      pages: ParsedReturnSlipPage[];
    }
  | { ok: false; message: string };

/**
 * 返品伝票1枚（1ページ）のOCRテキストから、伝票番号・日付・明細を拾う。
 * 拾えなかった項目は空にして notes に理由を入れる。結果は必ず人が原本と見比べる前提。
 */
export function parseReturnSlipText(text: string): ParsedReturnSlip {
  const normalized = normalizeSlipText(text);
  const notes: string[] = [];
  const rawSlipNo = /(?<![A-Z0-9])[A-Z]{1,3}\d{6,9}(?!\d)/.exec(normalized)?.[0] ?? "";
  // OCRは数字の0を英字のOと読むことがある。英字2文字のあとにOが続く形は、0の読み違いとみなす。
  const slipNo = rawSlipNo.replace(/^([A-Z]{1,2})O(\d+)$/, "$10$2");
  const slipDate = findSlipDate(normalized);

  if (!slipNo) {
    notes.push("伝票番号を読み取れませんでした。");
  } else if (slipNo !== rawSlipNo) {
    notes.push(`伝票番号の英字「O」を数字の「0」として読みました（${rawSlipNo} → ${slipNo}）。原本と見比べてください。`);
  }
  if (!slipDate) {
    notes.push("伝票の日付を読み取れませんでした。");
  }

  // JANの出現位置で本文を区切り、そのJANに続く数字の中から検算が合う組を探す。
  const janMatches = [...normalized.matchAll(/(?<!\d)\d{13}(?!\d)/g)].filter((match) => isValidJan(match[0]));
  const lines: ParsedReturnSlip["lines"] = [];

  janMatches.forEach((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = janMatches[index + 1]?.index ?? normalized.length;
    const triple = findQuantityPriceAmount(extractNumbers(normalized.slice(start, end)));

    lines.push({
      jan: match[0],
      qty: triple?.qty ?? null,
      unitPrice: triple?.unitPrice ?? null,
      amount: triple?.amount ?? null,
    });
  });

  // 列ごとに読まれて数字がJANから離れた場合に備え、明細が1行だけなら伝票全体から探し直す。
  if (lines.length === 1 && lines[0].qty === null) {
    const triple = findQuantityPriceAmount(extractNumbers(normalized.replace(lines[0].jan, " ")));

    if (triple) {
      lines[0] = { jan: lines[0].jan, ...triple };
    }
  }

  if (lines.length === 0) {
    notes.push("JANを読み取れませんでした。");
  }

  const unresolved = lines.filter((line) => line.qty === null).length;

  if (unresolved > 0) {
    notes.push(`数量×単価＝金額が成り立つ数字を読み取れなかった明細が${unresolved}行あります。原本を見て入力してください。`);
  }

  return { slipNo, slipDate, lines, notes };
}

function normalizeSlipText(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[‐‑‒–—―−△▲]/g, "-")
    .replace(/[ \t　]+/g, " ");
}

/** YYMMDD（例: 261119）や 2026/11/19 の形の日付を探す。2020〜2039年だけを日付とみなす。 */
function findSlipDate(text: string) {
  for (const match of text.matchAll(/(?<!\d)(20[2-3]\d)[/.\-年](\d{1,2})[/.\-月](\d{1,2})/g)) {
    const date = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;

    if (isValidDateString(date)) {
      return date;
    }
  }

  for (const match of text.matchAll(/(?<![\d-])([2-3]\d)(\d{2})(\d{2})(?!\d)/g)) {
    const date = `20${match[1]}-${match[2]}-${match[3]}`;

    if (isValidDateString(date)) {
      return date;
    }
  }

  return "";
}

/** 文中の整数を絶対値で取り出す（カンマ区切りは外す）。 */
function extractNumbers(text: string) {
  const numbers: number[] = [];

  for (const match of text.matchAll(/(?<![\d.])\d{1,3}(?:,\d{3})+(?![\d.])|(?<![\d.])\d+(?![\d.])/g)) {
    const value = Number(match[0].replaceAll(",", ""));

    if (Number.isSafeInteger(value) && value > 0) {
      numbers.push(value);
    }
  }

  return numbers;
}

/**
 * 数字の並びから「数量 × 単価 ＝ 金額」が成り立つ組を探す。
 * 伝票では数量が単価より先に書かれているので、その順に並んだ組を優先し、同条件なら金額が大きい組を採る。
 */
function findQuantityPriceAmount(numbers: number[]) {
  let best: { qty: number; unitPrice: number; amount: number; inOrder: boolean } | null = null;

  for (let qtyIndex = 0; qtyIndex < numbers.length; qtyIndex += 1) {
    for (let priceIndex = 0; priceIndex < numbers.length; priceIndex += 1) {
      if (qtyIndex === priceIndex) {
        continue;
      }

      const qty = numbers[qtyIndex];
      const unitPrice = numbers[priceIndex];
      const amount = qty * unitPrice;

      // 数量1や単価1の組は、偶然成り立ってしまうので採らない。
      if (qty < 2 || unitPrice < 2 || qty > 100_000 || !numbers.includes(amount)) {
        continue;
      }

      const inOrder = qtyIndex < priceIndex;

      if (!best || (inOrder && !best.inOrder) || (inOrder === best.inOrder && amount > best.amount)) {
        best = { qty, unitPrice, amount, inOrder };
      }
    }
  }

  return best ? { qty: best.qty, unitPrice: best.unitPrice, amount: best.amount } : null;
}
