import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSelloutMonthlyChartRows, buildSelloutRetailerOrder } from "@/lib/sellout-view";
import type { SelloutEntry } from "@/lib/types";

function buildEntry(overrides: Partial<SelloutEntry>): SelloutEntry {
  return {
    id: "entry",
    importId: "import",
    clientId: "client",
    periodStart: "2026-09-01",
    periodEnd: "2026-09-30",
    retailer: "ロフト",
    storeCode: "",
    storeName: "銀座ロフト",
    matchedStoreCode: "",
    matchedStoreName: "銀座ロフト",
    jan: "4573587783667",
    productName: "テスト商品",
    qty: 1,
    amount: 1000,
    stock: null,
    ...overrides,
  };
}

test("月別グラフの行に小売企業別の売上内訳を持たせる", () => {
  const rows = buildSelloutMonthlyChartRows([
    buildEntry({ retailer: "ロフト", amount: 3000 }),
    buildEntry({ retailer: "ロフト", amount: 1000 }),
    buildEntry({ retailer: "ハンズ", amount: 6000 }),
    buildEntry({ retailer: "ハンズ", periodStart: "2026-10-01", periodEnd: "2026-10-31", amount: 500 }),
  ]);

  assert.deepEqual(
    rows.map((row) => [row.label, row.amount, row.amountByRetailer]),
    [
      ["2026-09", 10000, { ロフト: 4000, ハンズ: 6000 }],
      ["2026-10", 500, { ハンズ: 500 }],
    ],
  );
});

test("色割当の並びは主要チェーンを固定位置にし、データ量で入れ替わらない", () => {
  const order = buildSelloutRetailerOrder([
    buildEntry({ retailer: "ハンズ", amount: 999999 }),
    buildEntry({ retailer: "ロフト", amount: 1 }),
    buildEntry({ retailer: "その他", amount: 5 }),
    buildEntry({ retailer: "ミニストップ", amount: 5 }),
  ]);

  // 売上がハンズの方が大きくても、ロフトが先頭（＝同じ色）のまま
  assert.equal(order.indexOf("ロフト"), 0);
  assert.equal(order.indexOf("ハンズ"), 1);
  // 主要チェーン以外は後ろに続き、「その他」は最後
  assert.equal(order[order.length - 1], "その他");
  assert.ok(order.indexOf("ミニストップ") > order.indexOf("アインズ"));
});
