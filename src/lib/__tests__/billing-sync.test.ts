import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeSuspectedDuplicates,
  duplicateSearchWindow,
  findSuspectedDuplicates,
  parseSuspectedDuplicates,
} from "@/lib/billing/duplicates";
import { decideSyncAction, needsAttention } from "@/lib/billing/sync-plan";
import { formatSyncSummaryForSlack } from "@/lib/billing/sync-report";
import type { SyncOutcome, SyncSummary } from "@/lib/billing/sync";
import { decryptSecret, encryptSecret } from "@/lib/freee/crypto";

const remote = { dealStatus: "unregistered", paymentStatus: "unsettled" };

test("freeeに無い帳票は作成し、内容が同じなら何もせず、違えば更新する", () => {
  assert.equal(
    decideSyncAction({ desired: { blocked: false, fingerprint: "a" }, remote: null, syncedFingerprint: null }),
    "create",
  );
  assert.equal(
    decideSyncAction({ desired: { blocked: false, fingerprint: "a" }, remote, syncedFingerprint: "a" }),
    "unchanged",
  );
  assert.equal(
    decideSyncAction({ desired: { blocked: false, fingerprint: "b" }, remote, syncedFingerprint: "a" }),
    "update",
  );
  // DBに記録が無いままfreeeで見つかった帳票は、中身が分からないので更新して揃える。
  assert.equal(
    decideSyncAction({ desired: { blocked: false, fingerprint: "a" }, remote, syncedFingerprint: null }),
    "update",
  );
});

test("作成を止める帳票は、freeeに残っているかどうかで知らせ方を変える", () => {
  assert.equal(
    decideSyncAction({ desired: { blocked: true, fingerprint: "" }, remote: null, syncedFingerprint: null }),
    "blocked",
  );
  assert.equal(
    decideSyncAction({ desired: { blocked: true, fingerprint: "" }, remote, syncedFingerprint: "a" }),
    "blocked_existing",
  );
});

test("不要になった帳票は取消すが、取引登録済み・入金済みなら人に任せる", () => {
  assert.equal(decideSyncAction({ desired: null, remote: null, syncedFingerprint: null }), "none");
  assert.equal(decideSyncAction({ desired: null, remote, syncedFingerprint: "a" }), "cancel");
  assert.equal(
    decideSyncAction({
      desired: null,
      remote: { dealStatus: "registered", paymentStatus: "unsettled" },
      syncedFingerprint: "a",
    }),
    "needs_manual_cancel",
  );
  assert.equal(
    decideSyncAction({
      desired: null,
      remote: { dealStatus: "unregistered", paymentStatus: "settled" },
      syncedFingerprint: "a",
    }),
    "needs_manual_cancel",
  );
});

function outcome(overrides: Partial<SyncOutcome>): SyncOutcome {
  return {
    kind: "wholesaler_invoice",
    partnerName: "サンプル問屋",
    billingPartnerId: "p1",
    clientId: null,
    action: "create",
    amountExcludingTax: 100000,
    totalAmount: 110000,
    freeeNumber: "INV-0000000050",
    freeeUrl: "https://example.test/invoices/1",
    updatedAfterSent: false,
    message: "",
    ...overrides,
  };
}

function summary(overrides: Partial<SyncSummary>): SyncSummary {
  return { month: "2026-11", outcomes: [], globalIssues: [], remaining: 0, ...overrides };
}

test("知らせることが無ければSlackには投稿しない", () => {
  assert.equal(
    formatSyncSummaryForSlack(summary({ outcomes: [outcome({ action: "unchanged" }), outcome({ action: "not_auto" })] }), {
      trigger: "auto",
    }),
    null,
  );
});

test("作成だけなら全員への通知は付けず、送付を促す", () => {
  const text = formatSyncSummaryForSlack(summary({ outcomes: [outcome({})] }), { trigger: "auto" });

  assert.ok(text);
  assert.equal(text.includes("<!channel>"), false);
  assert.match(text, /2026年11月分の帳票をfreeeに自動で作成・更新しました/);
  assert.match(text, /請求書｜サンプル問屋：¥110,000（税込）　INV-0000000050/);
  assert.match(text, /取引先へ送付してください/);
});

test("止めた帳票や、送付済みを更新した帳票があれば全員に知らせる", () => {
  const blocked = formatSyncSummaryForSlack(
    summary({ outcomes: [outcome({ action: "blocked", message: "金額がマイナスです。", freeeNumber: "", freeeUrl: "" })] }),
    { trigger: "auto" },
  );
  const resent = formatSyncSummaryForSlack(
    summary({ outcomes: [outcome({ action: "update", updatedAfterSent: true })] }),
    { trigger: "manual" },
  );

  assert.ok(blocked?.startsWith("<!channel> "));
  assert.match(blocked ?? "", /確認が必要（1件）/);
  assert.match(blocked ?? "", /金額がマイナスです。/);
  assert.ok(resent?.startsWith("<!channel> "));
  assert.match(resent ?? "", /送り直してください/);
});

test("トークンは暗号化して保存し、同じ鍵でだけ元に戻せる", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const otherKey = Buffer.alloc(32, 8).toString("base64");
  const encrypted = encryptSecret("secret-token", key);

  assert.notEqual(encrypted, "secret-token");
  assert.equal(encrypted.includes("secret-token"), false);
  assert.equal(decryptSecret(encrypted, key), "secret-token");
  assert.notEqual(encryptSecret("secret-token", key), encrypted);
  assert.throws(() => decryptSecret(encrypted, otherKey));
  assert.throws(() => encryptSecret("x", "short"));
});

test("手で作った帳票を探す日付の範囲は、対象月の21日から翌月20日まで", () => {
  assert.deepEqual(duplicateSearchWindow("2026-11", "2026-11-30"), { from: "2026-11-21", to: "2026-12-20" });
  // 年をまたぐ月。
  assert.deepEqual(duplicateSearchWindow("2026-12", "2026-12-31"), { from: "2026-12-21", to: "2027-01-20" });
  // 日付を例外的に指定した帳票は、その日付まで範囲を広げる（同じ印の帳票を見つけるため）。
  assert.deepEqual(duplicateSearchWindow("2026-07", "2026-12-03"), { from: "2026-07-21", to: "2026-12-03" });
  assert.deepEqual(duplicateSearchWindow("2026-07", "2026-07-01"), { from: "2026-07-01", to: "2026-08-20" });
});

test("アプリの印が無い帳票だけを二重の疑いとして拾い、金額が同じものを先に並べる", () => {
  const existing = (id: number, totalAmount: number, memo: string, documentDate = "2026-11-30") => ({
    id,
    number: `INV-${id}`,
    documentDate,
    totalAmount,
    reportUrl: `https://example.test/${id}`,
    memo,
  });
  const found = findSuspectedDuplicates(
    [
      existing(1, 32578, "", "2026-11-25"),
      // アプリが別の月・別の種別で作った帳票は、二重ではない。
      existing(2, 838448, "oms:2026-10:wholesaler_invoice:partner:-"),
      existing(3, 838448, "経理メモ"),
    ],
    838448,
  );

  assert.deepEqual(
    found.map((duplicate) => [duplicate.id, duplicate.sameAmount]),
    [
      [3, true],
      [1, false],
    ],
  );
  assert.match(describeSuspectedDuplicates(found), /同じ取引先・同じ金額.*INV-3・2026-11-30・¥838,448/);
  assert.match(describeSuspectedDuplicates(found.slice(1)), /^同じ取引先の帳票がfreeeにあります（INV-1・2026-11-25・¥32,578）/);
  assert.equal(findSuspectedDuplicates([existing(2, 838448, "oms:2026-11:x:y:z")], 838448).length, 0);
});

test("二重の疑いは人に知らせる。DBに保存した一覧は、形が崩れていても読める", () => {
  assert.equal(needsAttention("duplicate_suspected"), true);
  assert.deepEqual(parseSuspectedDuplicates(null), []);
  assert.deepEqual(parseSuspectedDuplicates([null, { id: 7, number: "INV-7", date: "2026-11-30", totalAmount: 100, url: "", sameAmount: true }]), [
    { id: 7, number: "INV-7", date: "2026-11-30", totalAmount: 100, url: "", sameAmount: true },
  ]);
});
