// freeeの帳票に対して何をするかを決める（純粋な判断だけ。freeeにもDBにも触らない）。

export type SyncAction =
  /** freeeに新しく作る。 */
  | "create"
  /** freeeの帳票を今の計算結果で上書きする。 */
  | "update"
  /** 前回送った内容と同じなので何もしない。 */
  | "unchanged"
  /** 不要になった帳票を取消す。 */
  | "cancel"
  /** 不要になったが、取引登録済みか入金済みなので人が判断する。 */
  | "needs_manual_cancel"
  /** 作成を止める理由があり、freeeにもまだ無い。 */
  | "blocked"
  /** 作成を止める理由があるのに、freeeには以前作った帳票が残っている。 */
  | "blocked_existing"
  /** 作る必要も、freee側の帳票も無い。 */
  | "none";

export type SyncDecisionInput = {
  /** 今の計算で作るべき帳票。不要なら null。 */
  desired: { blocked: boolean; fingerprint: string } | null;
  /** freeeにある（取消されていない）帳票。無ければ null。 */
  remote: { dealStatus: string; paymentStatus: string } | null;
  /** 前回freeeへ送った内容の指紋。 */
  syncedFingerprint: string | null;
};

export function decideSyncAction(input: SyncDecisionInput): SyncAction {
  const { desired, remote } = input;

  if (!desired) {
    if (!remote) {
      return "none";
    }

    // 取消すとfreee側で紐づく取引も消えるので、会計に登録済み・入金済みのものは自動では取消さない。
    return remote.dealStatus === "registered" || remote.paymentStatus === "settled"
      ? "needs_manual_cancel"
      : "cancel";
  }

  if (desired.blocked) {
    return remote ? "blocked_existing" : "blocked";
  }

  if (!remote) {
    return "create";
  }

  return input.syncedFingerprint === desired.fingerprint ? "unchanged" : "update";
}

/** 人に知らせる必要がある結果かどうか（Slackで全員に通知する判断に使う）。 */
export function needsAttention(action: string) {
  return (
    action === "blocked" ||
    action === "blocked_existing" ||
    action === "needs_manual_cancel" ||
    action === "failed" ||
    action === "mismatch" ||
    action === "duplicate_suspected"
  );
}
