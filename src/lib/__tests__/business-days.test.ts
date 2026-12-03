import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addMonths,
  isBusinessDay,
  isJapaneseHoliday,
  jstCurrentMonth,
  jstToday,
  lastBusinessDayOfMonth,
  lastDayOfMonth,
  resolveAutoRunMonth,
} from "@/lib/business-days";
import { calculatePaymentDate, formatPaymentTerms } from "@/lib/payment-terms";

// 内閣府が公表している祝日（振替休日・国民の休日を含む）。
const HOLIDAYS_2026 = [
  "2026-01-01",
  "2026-01-12",
  "2026-02-11",
  "2026-02-23",
  "2026-03-20",
  "2026-04-29",
  "2026-05-03",
  "2026-05-04",
  "2026-05-05",
  "2026-05-06",
  "2026-07-20",
  "2026-08-11",
  "2026-09-21",
  "2026-09-22",
  "2026-09-23",
  "2026-10-12",
  "2026-11-03",
  "2026-11-23",
];

const HOLIDAYS_2027 = [
  "2027-01-01",
  "2027-01-11",
  "2027-02-11",
  "2027-02-23",
  "2027-03-21",
  "2027-03-22",
  "2027-04-29",
  "2027-05-03",
  "2027-05-04",
  "2027-05-05",
  "2027-07-19",
  "2027-08-11",
  "2027-09-20",
  "2027-09-23",
  "2027-10-11",
  "2027-11-03",
  "2027-11-23",
];

function holidaysOfYear(year: number) {
  const result: string[] = [];

  for (let month = 1; month <= 12; month += 1) {
    const monthKey = `${year}-${String(month).padStart(2, "0")}`;
    const lastDay = Number(lastDayOfMonth(monthKey).slice(8, 10));

    for (let day = 1; day <= lastDay; day += 1) {
      const date = `${monthKey}-${String(day).padStart(2, "0")}`;

      if (isJapaneseHoliday(date)) {
        result.push(date);
      }
    }
  }

  return result;
}

test("2026年と2027年の祝日が公表どおりに計算できる", () => {
  assert.deepEqual(holidaysOfYear(2026), HOLIDAYS_2026);
  assert.deepEqual(holidaysOfYear(2027), HOLIDAYS_2027);
});

test("日本時間の日付は、UTCで前日でも日本の日付になる", () => {
  // 2026-11-30 23:30 UTC = 2026-12-01 08:30 JST
  const nowMs = Date.UTC(2026, 10, 30, 23, 30);

  assert.equal(jstToday(nowMs), "2026-12-01");
  assert.equal(jstCurrentMonth(nowMs), "2026-12");
  // 2026-11-30 09:00 UTC = 2026-11-30 18:00 JST
  assert.equal(jstToday(Date.UTC(2026, 10, 30, 9, 0)), "2026-11-30");
});

test("月の足し算と月末日", () => {
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2026-01", -1), "2025-12");
  assert.equal(addMonths("2026-11", 2), "2027-01");
  assert.equal(lastDayOfMonth("2026-02"), "2026-02-28");
  assert.equal(lastDayOfMonth("2028-02"), "2028-02-29");
});

test("土日と祝日と会社休業日は営業日ではない", () => {
  assert.equal(isBusinessDay("2026-11-28"), false); // 土曜
  assert.equal(isBusinessDay("2026-11-29"), false); // 日曜
  assert.equal(isBusinessDay("2026-11-23"), false); // 勤労感謝の日
  assert.equal(isBusinessDay("2026-11-30"), true);
  assert.equal(isBusinessDay("2026-12-30", ["2026-12-30"]), false);
});

test("最終営業日は月末から遡った最初の営業日", () => {
  assert.equal(lastBusinessDayOfMonth("2026-11"), "2026-11-30"); // 月曜
  assert.equal(lastBusinessDayOfMonth("2026-10"), "2026-10-30"); // 31日が土曜
  assert.equal(lastBusinessDayOfMonth("2027-01"), "2027-01-29"); // 30・31日が土日
  assert.equal(lastBusinessDayOfMonth("2026-04"), "2026-04-30"); // 29日は祝日だが30日は木曜
  assert.equal(lastBusinessDayOfMonth("2029-04"), "2029-04-27"); // 28土・29日(祝)・30月(振替)
});

test("年末は会社休業日を除いて最終営業日を決める", () => {
  const yearEnd = ["2026-12-29", "2026-12-30", "2026-12-31"];

  assert.equal(lastBusinessDayOfMonth("2026-12"), "2026-12-31");
  assert.equal(lastBusinessDayOfMonth("2026-12", yearEnd), "2026-12-28");
});

test("自動作成の対象月は、最終営業日を迎えた月。逃した場合は数日だけ前月を拾う", () => {
  assert.equal(resolveAutoRunMonth("2026-11-27"), null);
  assert.equal(resolveAutoRunMonth("2026-11-30"), "2026-11");
  // 10月の最終営業日は30日。31日（土）と11月の最初の数日は10月分を拾う。
  assert.equal(resolveAutoRunMonth("2026-10-31"), "2026-10");
  assert.equal(resolveAutoRunMonth("2026-11-04"), "2026-10");
  assert.equal(resolveAutoRunMonth("2026-11-05"), null);
});

test("入金期日は「何か月後の何日」。31日は月末に寄せる", () => {
  assert.equal(calculatePaymentDate("2026-11", { monthOffset: 1, day: 31 }), "2026-12-31");
  assert.equal(calculatePaymentDate("2026-12", { monthOffset: 2, day: 20 }), "2027-02-20");
  assert.equal(calculatePaymentDate("2027-01", { monthOffset: 1, day: 31 }), "2027-02-28");
  assert.equal(calculatePaymentDate("2026-11", { monthOffset: 0, day: 30 }), "2026-11-30");
  assert.throws(() => calculatePaymentDate("2026-11", { monthOffset: 1, day: 0 }));
});

test("入金期日の設定を日本語で表示する", () => {
  assert.equal(formatPaymentTerms({ monthOffset: 1, day: 31 }), "翌月末");
  assert.equal(formatPaymentTerms({ monthOffset: 2, day: 20 }), "翌々月20日");
  assert.equal(formatPaymentTerms({ monthOffset: 0, day: 25 }), "当月25日");
});
