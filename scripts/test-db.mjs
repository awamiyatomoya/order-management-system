// このMacの中で、テスト用のSupabase（データベース・ログイン・ファイル置き場）を動かす。
// Docker Desktop が起動している必要がある。
//
//   node scripts/test-db.mjs start   … 起動する（初回はテーブルも作る）。接続先を .env.test.local に書き込む
//   node scripts/test-db.mjs stop    … 止める（データは残る）
//   node scripts/test-db.mjs reset   … テーブルを作り直す（テスト用DBのデータは全部消える）
//   node scripts/test-db.mjs status  … 動いているかを見る
//
// このリポジトリの supabase/ フォルダは本番のプロジェクトに関連付けてあるので、そこでは動かさない。
// 作業用のフォルダ（.test-db/、Git管理外）に設定とマイグレーションの写しを置き、Supabaseのツールには
// 必ずそのフォルダを指定する。こうしておくと、ツールが本番に向かう余地が無い。

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workdir = path.join(root, ".test-db");
const envFile = path.join(root, ".env.test.local");
const supabaseBin = path.join(root, "node_modules/.bin/supabase");

// Docker Desktop は docker コマンドを次の場所に置く。ターミナルの設定に関係なく見つかるようにしておく。
const childEnv = {
  ...process.env,
  PATH: [
    "/Applications/Docker.app/Contents/Resources/bin",
    path.join(process.env.HOME ?? "", ".docker/bin"),
    process.env.PATH ?? "",
  ].join(":"),
};

/** テストに要らない部品は起動しない（ダウンロードとメモリの節約）。 */
const EXCLUDED_SERVICES = "realtime,edge-runtime,logflare,vector,imgproxy,supavisor";

// 本番と同じPostgres 17。メールは実際には送られず、http://127.0.0.1:54324 で中身を見られる。
const CONFIG = `project_id = "oms-test"

[api]
port = 54321

[db]
port = 54322
major_version = 17

[db.seed]
enabled = false

[studio]
port = 54323

[auth]
site_url = "http://localhost:3001"
additional_redirect_urls = ["http://localhost:3001/**"]

[auth.email]
enable_confirmations = false
`;

function stop(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function prepareWorkdir() {
  const target = path.join(workdir, "supabase");

  mkdirSync(target, { recursive: true });
  writeFileSync(path.join(target, "config.toml"), CONFIG);
  rmSync(path.join(target, "migrations"), { recursive: true, force: true });
  cpSync(path.join(root, "supabase/migrations"), path.join(target, "migrations"), { recursive: true });
}

function supabase(args, options = {}) {
  if (!existsSync(supabaseBin)) {
    stop("Supabaseのツールが入っていません。npm install を実行してください。");
  }

  return spawnSync(supabaseBin, [...args, "--workdir", workdir], {
    cwd: workdir,
    env: childEnv,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
}

function requireDocker() {
  const result = spawnSync("docker", ["info"], { stdio: "ignore", env: childEnv });

  if (result.error || result.status !== 0) {
    stop("Docker が動いていません。Docker Desktop を起動してから、もう一度実行してください。");
  }
}

/** 起動中のテスト用Supabaseの接続先を .env.test.local に書き込む（値は画面に出さない）。 */
function writeConnectionToEnvFile() {
  const result = supabase(["status", "-o", "json"], { capture: true });
  let status;

  try {
    status = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
  } catch {
    stop(`接続先を読み取れませんでした。\n${result.stderr.trim()}`);
  }

  const values = {
    NEXT_PUBLIC_SUPABASE_URL: status.API_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: status.ANON_KEY ?? status.PUBLISHABLE_KEY,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY ?? status.SECRET_KEY,
  };
  const missing = Object.keys(values).filter((key) => !values[key]);

  if (missing.length > 0) {
    stop(`接続先に足りない値があります: ${missing.join(", ")}（読み取れた項目: ${Object.keys(status).join(", ")}）`);
  }

  if (!existsSync(envFile)) {
    stop(".env.test.local がありません。");
  }

  let text = readFileSync(envFile, "utf8");

  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp(`^${key}=.*$`, "m");

    text = line.test(text) ? text.replace(line, `${key}=${value}`) : `${text.trimEnd()}\n${key}=${value}\n`;
  }

  writeFileSync(envFile, text);
  console.log(`接続先を .env.test.local に書き込みました（${values.NEXT_PUBLIC_SUPABASE_URL}）。`);
}

const command = process.argv[2];

if (command === "start") {
  requireDocker();
  prepareWorkdir();

  if (supabase(["start", "-x", EXCLUDED_SERVICES]).status !== 0) {
    stop("テスト用のSupabaseを起動できませんでした。");
  }

  writeConnectionToEnvFile();
  console.log("テスト用DBの管理画面: http://127.0.0.1:54323");
} else if (command === "stop") {
  requireDocker();
  process.exit(supabase(["stop"]).status ?? 1);
} else if (command === "reset") {
  requireDocker();
  prepareWorkdir();
  process.exit(supabase(["db", "reset"]).status ?? 1);
} else if (command === "status") {
  requireDocker();
  process.exit(supabase(["status"]).status ?? 1);
} else {
  stop("使い方: node scripts/test-db.mjs start | stop | reset | status");
}
