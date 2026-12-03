// テスト環境（テスト用のSupabaseとfreeeのテスト事業所）につないで開発サーバーを起動する。
//
//   node scripts/dev-test.mjs        → http://localhost:3001
//
// 接続先は .env.test.local から読む。Next.js は .env.local（本番につながる設定）も必ず読み込むので、
// 何もしないと、テスト用の設定に書き忘れた値が本番の値で埋まってしまう。それを防ぐために、
//   1. テスト用のSupabaseの3つの値がそろっていて、本番と別のものであることを起動前に確かめる
//   2. .env.local にしか無い値は、空にしてから起動する（文字読み取りのキーだけは例外）
// 値そのものは画面に出さない。

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const TEST_ENV_FILE = ".env.test.local";
const PRODUCTION_ENV_FILE = ".env.local";
const PORT = "3001";
const SUPABASE_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
/** 本番用の設定から引き継いでよい値。読み取るだけの外部サービスのキーに限る。 */
const INHERITABLE_KEYS = new Set(["GOOGLE_CLOUD_VISION_API_KEY"]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readEnvFile(name) {
  const file = path.join(root, name);

  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : null;
}

function stop(message) {
  console.error(`\nテスト環境を起動できません: ${message}\n`);
  process.exit(1);
}

function supabaseHost(value) {
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
}

const testEnv = readEnvFile(TEST_ENV_FILE);

if (!testEnv) {
  stop(`${TEST_ENV_FILE} がありません。`);
}

const emptyKeys = SUPABASE_KEYS.filter((key) => !testEnv[key]?.trim());

if (emptyKeys.length > 0) {
  stop(`${TEST_ENV_FILE} の次の値が空です: ${emptyKeys.join(", ")}`);
}

const testHost = supabaseHost(testEnv.NEXT_PUBLIC_SUPABASE_URL);

if (!testHost) {
  stop("NEXT_PUBLIC_SUPABASE_URL がURLの形になっていません。");
}

const productionEnv = readEnvFile(PRODUCTION_ENV_FILE) ?? {};

if (testHost === supabaseHost(productionEnv.NEXT_PUBLIC_SUPABASE_URL ?? "")) {
  stop(`${TEST_ENV_FILE} のSupabaseが本番と同じです。テスト用のプロジェクトのURLを入れてください。`);
}

for (const key of SUPABASE_KEYS.slice(1)) {
  if (productionEnv[key] && productionEnv[key].trim() === testEnv[key].trim()) {
    stop(`${TEST_ENV_FILE} の ${key} が本番と同じ値です。テスト用のプロジェクトの値を入れてください。`);
  }
}

const env = { ...process.env };

// 本番用の設定にしか無い値が、テスト環境に紛れ込まないようにする。
for (const key of Object.keys(productionEnv)) {
  if (!INHERITABLE_KEYS.has(key)) {
    env[key] = "";
  }
}

for (const [key, value] of Object.entries(testEnv)) {
  env[key] = value;
}

const siteUrl = `http://localhost:${PORT}`;

env.NEXT_PUBLIC_SITE_URL = siteUrl;
env.NEXT_PUBLIC_APP_ENV_LABEL = env.NEXT_PUBLIC_APP_ENV_LABEL?.trim() || "テスト環境";
env.OMS_DIST_DIR = ".next-test";

if (!env.FREEE_REDIRECT_URI?.trim()) {
  env.FREEE_REDIRECT_URI = `${siteUrl}/api/freee/callback`;
}

console.log(`テスト環境で起動します: ${siteUrl}（Supabase: ${testHost}）`);

const child = spawn(
  process.execPath,
  [path.join(root, "node_modules/next/dist/bin/next"), "dev", "-p", PORT],
  { cwd: root, env, stdio: "inherit" },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("exit", (code) => process.exit(code ?? 0));
