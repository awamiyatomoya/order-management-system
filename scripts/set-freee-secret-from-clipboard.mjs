// クリップボードにコピーした freee の Client Secret を、テスト用の設定ファイル（.env.test.local）に書き込む。
// 値は画面に出さない。書き込んだあと、クリップボードは空にする。
//
//   1. freeeのアプリ管理の画面で Client Secret をコピーする
//   2. node scripts/set-freee-secret-from-clipboard.mjs

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".env.test.local");
const KEY = "FREEE_CLIENT_SECRET";

function stop(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

if (!existsSync(envFile)) {
  stop(".env.test.local がありません。");
}

const secret = execFileSync("pbpaste", { encoding: "utf8" }).trim();

// freeeの Client Secret は、英数字と - _ だけの長い文字列。違うものがコピーされていたら書き込まない。
if (!/^[A-Za-z0-9_-]{40,200}$/.test(secret)) {
  stop("クリップボードの中身が Client Secret の形ではありません。Client Secret の文字全体をコピーし直してください。");
}

const text = readFileSync(envFile, "utf8");
const line = new RegExp(`^${KEY}=.*$`, "m");

writeFileSync(envFile, line.test(text) ? text.replace(line, `${KEY}=${secret}`) : `${text.trimEnd()}\n${KEY}=${secret}\n`);
execFileSync("pbcopy", { input: "" });

console.log(`Client Secret（${secret.length}文字）を .env.test.local に書き込み、クリップボードを空にしました。`);
