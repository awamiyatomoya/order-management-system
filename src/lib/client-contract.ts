import { addMonths } from "@/lib/business-days";

// 契約が終わったクライアントを、いつから画面に出さないかの判断（純粋な判断だけ）。
//
// 終了月の分の請求や振り込みは、翌月に作業する。そのため終了月の翌月まではクライアントを出し、
// その次の月から出さない。例: 終了月が 2026-12 なら、2027-01 までは出て、2027-02 から出ない。

type ContractClient = { contractEndMonth: string | null };

/** 契約の終了月を過ぎ、締め作業の月も終わっているクライアントかどうか。 */
export function isClientEnded(client: ContractClient, currentMonth: string) {
  return client.contractEndMonth !== null && addMonths(client.contractEndMonth, 1) < currentMonth;
}

/** 画面の選択肢に出すクライアントだけを残す。 */
export function filterActiveClients<T extends ContractClient>(clients: T[], currentMonth: string) {
  return clients.filter((client) => !isClientEnded(client, currentMonth));
}

/** この月から、クライアントが画面に出なくなる。 */
export function clientHiddenFromMonth(contractEndMonth: string) {
  return addMonths(contractEndMonth, 2);
}
