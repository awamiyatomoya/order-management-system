// 本番のDBから、テスト用のDBへデータを複製する。テスト環境で過去月の帳票を確かめるために使う。
//
//   node scripts/copy-production-to-test-db.mjs                 … 件数を見るだけ（何も書き込まない）
//   node scripts/copy-production-to-test-db.mjs --confirm=<ref>  … テスト用DBの中身を入れ替える
//
// <ref> は複製先の名前。件数を見るだけの実行をすると、指定する値が表示される。
// 打ち間違いで別のDBを消さないように、実行のたびに指定させる。
//
// 本番（.env.local）は読むだけで、書き込みは一切しない。書き込み先は .env.test.local のDBだけ。
// 複製するのは、マスタ・受注・返品・請求の設定。次のものは複製しない:
//   - ログインの利用者（テスト環境では、最初に開いたときに作り直す）
//   - freeeの接続情報、作成済み帳票の記録、実行の記録（本番のfreeeとつながってしまうため）
//   - 発注書や返品伝票の原本ファイル、売上データ、店舗紹介、削除の記録

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";

const PAGE_SIZE = 500;

/** 複製する表。参照される側が先になる順に並べる（消すときは逆順）。key は主キーの列。 */
const TABLES = [
  { name: "billing_partners", key: ["id"] },
  { name: "clients", key: ["id"] },
  { name: "suppliers", key: ["id"] },
  { name: "products", key: ["client_id", "jan"] },
  { name: "import_batches", key: ["id"] },
  { name: "orders", key: ["id"] },
  { name: "order_lines", key: ["id"] },
  { name: "returns", key: ["id"] },
  { name: "return_lines", key: ["id"] },
  { name: "delivery_destinations", key: ["wholesaler_name", "code"] },
  { name: "stores", key: ["id"] },
  { name: "store_locations", key: ["store_code"] },
  { name: "company_holidays", key: ["holiday_date"] },
];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function stop(message) {
  console.error(`\n中止しました: ${message}\n`);
  process.exit(1);
}

function connect(envFile) {
  const file = path.join(root, envFile);

  if (!existsSync(file)) {
    stop(`${envFile} がありません。`);
  }

  const env = parseEnv(readFileSync(file, "utf8"));
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !key) {
    stop(`${envFile} に NEXT_PUBLIC_SUPABASE_URL と SUPABASE_SERVICE_ROLE_KEY が必要です。`);
  }

  return {
    // クラウドのSupabaseはプロジェクト名、このMacの中のSupabaseは「127.0.0.1:54321」のような場所で見分ける。
    ref: /\.supabase\.co$/.test(new URL(url).host) ? new URL(url).host.split(".")[0] : new URL(url).host,
    key,
    client: createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }),
  };
}

async function countRows(client, table) {
  const { count, error, status } = await client.from(table.name).select(table.key[0], { count: "exact", head: true });

  if (error) {
    throw new Error(`${table.name} の件数を読めません（HTTP ${status}）: ${error.message}`);
  }

  return count ?? 0;
}

async function readAll(client, table) {
  const rows = [];

  for (let from = 0; ; from += PAGE_SIZE) {
    let query = client.from(table.name).select("*");

    for (const column of table.key) {
      query = query.order(column, { ascending: true });
    }

    const { data, error } = await query.range(from, from + PAGE_SIZE - 1);

    if (error) {
      throw new Error(`${table.name} を読めません: ${error.message}`);
    }

    rows.push(...data);

    if (data.length < PAGE_SIZE) {
      return rows;
    }
  }
}

const source = connect(".env.local");
const target = connect(".env.test.local");

if (source.ref === target.ref || source.key === target.key) {
  stop(".env.test.local が本番と同じDBを指しています。");
}

const confirmed = process.argv.slice(2).find((arg) => arg.startsWith("--confirm="))?.slice("--confirm=".length);

console.log(`複製元（読むだけ）: 本番のDB`);
console.log(`複製先（中身を入れ替える）: ${target.ref}\n`);

const sourceCounts = new Map();

for (const table of TABLES) {
  const [inSource, inTarget] = await Promise.all([countRows(source.client, table), countRows(target.client, table)]);

  sourceCounts.set(table.name, inSource);
  console.log(`${table.name.padEnd(24)} 本番 ${String(inSource).padStart(6)} 件 / テスト ${String(inTarget).padStart(6)} 件`);
}

if (!confirmed) {
  console.log(`\n件数を表示しただけです。複製するには --confirm=${target.ref} を付けて実行してください。`);
  console.log("（テスト用DBの上の表の中身は、いったんすべて消えます）");
  process.exit(0);
}

if (confirmed !== target.ref) {
  stop(`--confirm の値が複製先（${target.ref}）と一致しません。`);
}

// 参照する側から順に消す。
for (const table of [...TABLES].reverse()) {
  const { error } = await target.client.from(table.name).delete().not(table.key[0], "is", null);

  if (error) {
    stop(`テスト用DBの ${table.name} を消せません: ${error.message}`);
  }
}

for (const table of TABLES) {
  const rows = await readAll(source.client, table);

  for (let from = 0; from < rows.length; from += PAGE_SIZE) {
    const { error } = await target.client.from(table.name).insert(rows.slice(from, from + PAGE_SIZE));

    if (error) {
      stop(`テスト用DBの ${table.name} に書き込めません: ${error.message}\n（本番とテストで表の形が違う可能性があります）`);
    }
  }

  const copied = await countRows(target.client, table);

  if (copied !== rows.length || rows.length !== sourceCounts.get(table.name)) {
    stop(`${table.name} の件数が合いません（本番 ${sourceCounts.get(table.name)} / 読み取り ${rows.length} / テスト ${copied}）。複製中に本番が更新された可能性があります。もう一度実行してください。`);
  }

  console.log(`${table.name.padEnd(24)} ${String(copied).padStart(6)} 件を複製しました`);
}

console.log("\n完了しました。");
