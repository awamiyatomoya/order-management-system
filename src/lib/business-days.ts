// 営業日の計算。日付はすべて "YYYY-MM-DD" の文字列で扱い、実行環境のタイムゾーンに左右されないようにする。
//
// 祝日は「国民の祝日に関する法律」の規則から計算する（外部サービスや年次更新が要るデータに頼らない）。
// 法改正やその年限りの祝日（即位の日など）は計算できないので、会社休業日の設定に足して吸収する。

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 今の日本時間の日付（YYYY-MM-DD）。 */
export function jstToday(nowMs: number = Date.now()) {
  return new Date(nowMs + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 今の日本時間の月（YYYY-MM）。 */
export function jstCurrentMonth(nowMs: number = Date.now()) {
  return jstToday(nowMs).slice(0, 7);
}

export function addDays(date: string, days: number) {
  return new Date(toUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 月を足す。addMonths("2026-12", 1) → "2027-01"。 */
export function addMonths(month: string, offset: number) {
  const [year, monthNumber] = parseMonth(month);
  const total = year * 12 + (monthNumber - 1) + offset;

  return `${Math.floor(total / 12)}-${pad(mod(total, 12) + 1)}`;
}

/** その月の末日（YYYY-MM-DD）。 */
export function lastDayOfMonth(month: string) {
  const [year, monthNumber] = parseMonth(month);
  const day = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();

  return `${month}-${pad(day)}`;
}

/** 0 = 日曜 … 6 = 土曜。 */
export function dayOfWeek(date: string) {
  return new Date(toUtcMs(date)).getUTCDay();
}

/** 国民の祝日・振替休日・国民の休日なら true。 */
export function isJapaneseHoliday(date: string) {
  return japaneseHolidaysOfYear(Number(date.slice(0, 4))).has(date);
}

/** 土日・祝日・会社休業日のどれでもない日なら true。 */
export function isBusinessDay(date: string, companyHolidays: Iterable<string> = []) {
  const weekday = dayOfWeek(date);

  if (weekday === 0 || weekday === 6) {
    return false;
  }

  if (isJapaneseHoliday(date)) {
    return false;
  }

  for (const holiday of companyHolidays) {
    if (holiday === date) {
      return false;
    }
  }

  return true;
}

/** その月の最終営業日。月の全日が休みなら null。 */
export function lastBusinessDayOfMonth(month: string, companyHolidays: Iterable<string> = []) {
  const holidays = new Set(companyHolidays);
  let date = lastDayOfMonth(month);

  while (date.slice(0, 7) === month) {
    if (isBusinessDay(date, holidays)) {
      return date;
    }

    date = addDays(date, -1);
  }

  return null;
}

/**
 * 今日の時点で自動作成の対象になる月を返す。
 * - 今月の最終営業日を迎えていれば今月。
 * - まだなら、前月の最終営業日から graceDays 日以内に限り前月（障害などで月末に動かなかった場合の取りこぼし用）。
 * - どちらでもなければ null。
 */
export function resolveAutoRunMonth(
  today: string,
  companyHolidays: Iterable<string> = [],
  graceDays = 5,
) {
  const holidays = new Set(companyHolidays);
  const currentMonth = today.slice(0, 7);
  const currentLastBusinessDay = lastBusinessDayOfMonth(currentMonth, holidays);

  if (currentLastBusinessDay && today >= currentLastBusinessDay) {
    return currentMonth;
  }

  const previousMonth = addMonths(currentMonth, -1);
  const previousLastBusinessDay = lastBusinessDayOfMonth(previousMonth, holidays);

  if (previousLastBusinessDay && today <= addDays(previousLastBusinessDay, graceDays)) {
    return previousMonth;
  }

  return null;
}

const holidayCache = new Map<number, Set<string>>();

function japaneseHolidaysOfYear(year: number) {
  const cached = holidayCache.get(year);

  if (cached) {
    return cached;
  }

  const base = new Set<string>();
  const add = (month: number, day: number) => base.add(`${year}-${pad(month)}-${pad(day)}`);

  add(1, 1); // 元日
  add(1, nthMonday(year, 1, 2)); // 成人の日
  add(2, 11); // 建国記念の日
  add(2, 23); // 天皇誕生日
  add(3, springEquinoxDay(year)); // 春分の日
  add(4, 29); // 昭和の日
  add(5, 3); // 憲法記念日
  add(5, 4); // みどりの日
  add(5, 5); // こどもの日
  add(7, nthMonday(year, 7, 3)); // 海の日
  add(8, 11); // 山の日
  add(9, nthMonday(year, 9, 3)); // 敬老の日
  add(9, autumnEquinoxDay(year)); // 秋分の日
  add(10, nthMonday(year, 10, 2)); // スポーツの日
  add(11, 3); // 文化の日
  add(11, 23); // 勤労感謝の日

  const holidays = new Set(base);

  // 振替休日: 祝日が日曜なら、その後の最初の「祝日でない日」が休日になる。
  for (const date of base) {
    if (dayOfWeek(date) !== 0) {
      continue;
    }

    let substitute = addDays(date, 1);

    while (base.has(substitute)) {
      substitute = addDays(substitute, 1);
    }

    holidays.add(substitute);
  }

  // 国民の休日: 前日と翌日がどちらも祝日の平日。
  for (const date of base) {
    const between = addDays(date, 1);

    if (!holidays.has(between) && base.has(addDays(between, 1)) && dayOfWeek(between) !== 0) {
      holidays.add(between);
    }
  }

  holidayCache.set(year, holidays);

  return holidays;
}

function nthMonday(year: number, month: number, nth: number) {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const firstMonday = 1 + mod(8 - firstWeekday, 7);

  return firstMonday + (nth - 1) * 7;
}

// 春分・秋分の日は天文計算で決まる。1980〜2099年に使える近似式。
function springEquinoxDay(year: number) {
  return Math.floor(20.8431 + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4);
}

function autumnEquinoxDay(year: number) {
  return Math.floor(23.2488 + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4);
}

function parseMonth(month: string): [number, number] {
  const match = /^(\d{4})-(\d{2})$/.exec(month);

  if (!match) {
    throw new Error(`月は YYYY-MM の形式で指定してください: ${month}`);
  }

  return [Number(match[1]), Number(match[2])];
}

function toUtcMs(date: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);

  if (!match) {
    throw new Error(`日付は YYYY-MM-DD の形式で指定してください: ${date}`);
  }

  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function mod(value: number, divisor: number) {
  return ((value % divisor) + divisor) % divisor;
}
