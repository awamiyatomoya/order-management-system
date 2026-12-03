// Slackへの通知（サーバー専用）。Incoming Webhook のURLは環境変数 SLACK_WEBHOOK_URL にだけ置く。
// 通知に失敗しても、呼び出し元の処理（帳票の作成など）は失敗させない。

export async function notifySlack(text: string): Promise<{ ok: boolean; skipped?: boolean }> {
  const url = process.env.SLACK_WEBHOOK_URL?.trim();

  if (!url) {
    console.warn("SLACK_WEBHOOK_URL が未設定のため、Slack通知を送りませんでした。");

    return { ok: false, skipped: true };
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      cache: "no-store",
    });

    if (!response.ok) {
      console.error(`Slack通知に失敗しました（HTTP ${response.status}）。`);
    }

    return { ok: response.ok };
  } catch (error) {
    console.error("Slack通知に失敗しました:", error instanceof Error ? error.message : error);

    return { ok: false };
  }
}
