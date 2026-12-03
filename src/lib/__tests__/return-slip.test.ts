import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkReturnDraft,
  isValidJan,
  parseReturnSlipText,
  type ReturnDraft,
  type ReturnProductCandidate,
} from "@/lib/return-slip";

const TODAY = "2026-12-01";

// 仕入返品伝票（業際統一伝票）をOCRにかけた結果を、取引先名と住所だけ架空のものに置き換えたもの。
// 罫線を「1」と読んだ数字（1195、1251550）や、合計欄の数字が混ざっている。
const OCR_SLIP_TEXT = `お得意先コード
お得意先
様
訂正区分
081701
サンプル問屋
仕入伝票
有無
受領印
仕入返品伝票
2
お届先コード
お届先名
ケース
006939
1
様
081701N
サンプル第1センター
実納品日
お届先住所
73587
0
HS0219880
261119
〒000
サンプル町1丁目2番地3号
21
1
4573587783667
149477
エシェンスCAZタリーマインショット
2480
1195
-195
1290
1251550
2
3
4
6
7
8
摘
要
-198
195
-251550
11/18
-251550
業際統一伝票`;

const product: ReturnProductCandidate = {
  clientId: "client-a",
  clientName: "メーカーA",
  productName: "ダーマインショット",
  wholesalePrice: 1290,
  retailPrice: 2480,
  taxRate: 0.1,
  fbpFeeRate: 0.08,
};

function buildDraft(overrides: Partial<ReturnDraft> = {}): ReturnDraft {
  return {
    slipNo: "HS0219880",
    slipDate: "2026-11-19",
    lines: [{ jan: "4573587783667", qty: 195, unitPrice: 1290, amount: 251550, clientId: null }],
    ...overrides,
  };
}

function candidates(entries: [string, ReturnProductCandidate[]][] = [["4573587783667", [product]]]) {
  return new Map(entries);
}

test("JANはチェックデジットまで確かめる", () => {
  assert.equal(isValidJan("4573587783667"), true);
  assert.equal(isValidJan("4580602370726"), true);
  assert.equal(isValidJan("4573587783668"), false);
  assert.equal(isValidJan("457358778366"), false);
  assert.equal(isValidJan("49123456"), true);
});

test("OCRの文字列から伝票番号・日付・JAN・数量・単価・金額を拾う", () => {
  const parsed = parseReturnSlipText(OCR_SLIP_TEXT);

  assert.equal(parsed.slipNo, "HS0219880");
  assert.equal(parsed.slipDate, "2026-11-19");
  assert.deepEqual(parsed.lines, [{ jan: "4573587783667", qty: 195, unitPrice: 1290, amount: 251550 }]);
  assert.deepEqual(parsed.notes, []);
});

test("全角の数字やマイナス記号の揺れがあっても読める", () => {
  const parsed = parseReturnSlipText(
    "ＨＳ０２１９８８１\n２６１１１９\n４５８０６０２３７０７２６\n２８９０\n△５２\n１，５０２\n▲７８，１０４",
  );

  assert.equal(parsed.slipNo, "HS0219881");
  assert.equal(parsed.slipDate, "2026-11-19");
  assert.deepEqual(parsed.lines, [{ jan: "4580602370726", qty: 52, unitPrice: 1502, amount: 78104 }]);
});

test("伝票番号の0をOと読み違えた場合は0に直し、確認を促す", () => {
  // Cloud Vision が実際に返した並び（取引先名と住所は架空のものに置き換え）。
  const parsed = parseReturnSlipText(
    "735870 HSO219881\n261119\n1 4580602370726\n149478\nスキンセラム\n2890\n1-52\n1-52\nI\n1502\n-78104\n合計\n11/18\n-52\n1-52\n-78104_\n-78104",
  );

  assert.equal(parsed.slipNo, "HS0219881");
  assert.equal(parsed.slipDate, "2026-11-19");
  assert.deepEqual(parsed.lines, [{ jan: "4580602370726", qty: 52, unitPrice: 1502, amount: 78104 }]);
  assert.equal(parsed.notes.length, 1);
  assert.match(parsed.notes[0], /HSO219881 → HS0219881/);
});

test("明細が複数ある伝票は、JANごとに数字を拾う", () => {
  const parsed = parseReturnSlipText(
    "HS0000001\n2026/11/19\n4573587783667 2480 -195 1290 -251550\n4580602370726 2890 -52 1502 -78104\n合計 -247 -329654",
  );

  assert.deepEqual(parsed.lines, [
    { jan: "4573587783667", qty: 195, unitPrice: 1290, amount: 251550 },
    { jan: "4580602370726", qty: 52, unitPrice: 1502, amount: 78104 },
  ]);
});

test("検算が合う数字が無い明細は空欄にして、確認を促す", () => {
  const parsed = parseReturnSlipText("HS0000002\n261119\n4573587783667\n-195\n1290\n-251560");

  assert.deepEqual(parsed.lines, [{ jan: "4573587783667", qty: null, unitPrice: null, amount: null }]);
  assert.equal(parsed.notes.length, 1);
});

test("伝票番号・日付・JANが読めなければ、その旨を返す", () => {
  const parsed = parseReturnSlipText("読めない伝票\n123");

  assert.equal(parsed.slipNo, "");
  assert.equal(parsed.slipDate, "");
  assert.deepEqual(parsed.lines, []);
  assert.equal(parsed.notes.length, 3);
});

test("検算が通った下書きは登録用の明細になる", () => {
  const result = checkReturnDraft(buildDraft(), candidates(), TODAY);

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].amount, 251550);
  assert.equal(result.lines[0].product.clientId, "client-a");
});

test("金額が空なら数量×単価で補う", () => {
  const draft = buildDraft({
    lines: [{ jan: "4573587783667", qty: 2, unitPrice: 1290, amount: null, clientId: null }],
  });

  assert.equal(checkReturnDraft(draft, candidates(), TODAY).lines[0].amount, 2580);
});

test("数量×単価が伝票の金額と合わなければ登録させない", () => {
  const draft = buildDraft({
    lines: [{ jan: "4573587783667", qty: 195, unitPrice: 1290, amount: 251560, clientId: null }],
  });
  const result = checkReturnDraft(draft, candidates(), TODAY);

  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /合いません/);
  assert.deepEqual(result.lines, []);
});

test("JANの誤り、マイナスの数量、商品マスタに無いJANは登録させない", () => {
  const draft = buildDraft({
    lines: [
      { jan: "4573587783668", qty: 1, unitPrice: 100, amount: null, clientId: null },
      { jan: "4573587783667", qty: -195, unitPrice: 1290, amount: null, clientId: null },
      { jan: "4580602370726", qty: 52, unitPrice: 1502, amount: 78104, clientId: null },
    ],
  });
  const result = checkReturnDraft(draft, candidates(), TODAY);

  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0], /チェックデジット/);
  assert.match(result.errors[1], /数量/);
  assert.match(result.errors[2], /商品マスタにありません/);
});

test("同じJANが複数メーカーにあるときは、選ぶまで登録させない", () => {
  const other = { ...product, clientId: "client-b", clientName: "メーカーB" };
  const map = candidates([["4573587783667", [product, other]]]);

  const unresolved = checkReturnDraft(buildDraft(), map, TODAY);
  const resolved = checkReturnDraft(
    buildDraft({
      lines: [{ jan: "4573587783667", qty: 195, unitPrice: 1290, amount: 251550, clientId: "client-b" }],
    }),
    map,
    TODAY,
  );

  assert.match(unresolved.errors[0], /複数のメーカー/);
  assert.equal(resolved.lines[0].product.clientId, "client-b");
});

test("上代が無い商品は手数料を計算できないので登録させない", () => {
  const result = checkReturnDraft(
    buildDraft(),
    candidates([["4573587783667", [{ ...product, retailPrice: null }]]]),
    TODAY,
  );

  assert.match(result.errors[0], /上代/);
});

test("未来の日付は登録させず、半年以上前の日付と単価の違いは注意にとどめる", () => {
  const future = checkReturnDraft(buildDraft({ slipDate: "2026-12-02" }), candidates(), TODAY);
  const old = checkReturnDraft(
    buildDraft({
      slipDate: "2026-05-01",
      lines: [{ jan: "4573587783667", qty: 195, unitPrice: 1200, amount: 234000, clientId: null }],
    }),
    candidates(),
    TODAY,
  );

  assert.match(future.errors[0], /今日より後/);
  assert.deepEqual(old.errors, []);
  assert.equal(old.warnings.length, 2);
  assert.equal(old.lines.length, 1);
});
