"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SyncOutcome, SyncSummary } from "@/lib/billing/sync";
import type {
  BillingDocumentState,
  BillingPartnerSetting,
  BillingPreviewData,
  BillingSettingsData,
  BillingSupplierSetting,
  FreeeConnectionStatus,
  FreeePartnerOption,
} from "@/lib/billing/types";
import { formatUnitPriceMilli } from "@/lib/freee-rounding";
import type {
  BillingClient,
  BillingDocumentDraft,
  BillingDocumentKind,
  BillingIssue,
  BillingSupplierMode,
} from "@/lib/monthly-billing";
import { jstCurrentMonth } from "@/lib/business-days";
import {
  previewMonthlyBilling,
  readFreeeConnectionStatus,
  syncMonthlyBilling,
} from "@/lib/supabase/billing-actions";
import {
  deleteBillingPartner,
  readBillingSettings,
  readFreeePartners,
  saveBillingPartner,
  setClientFreeePartner,
  updateClientBilling,
  updateSupplierBilling,
} from "@/lib/supabase/billing-settings-actions";

type BillingTab = "documents" | "settings";

const DOCUMENT_KIND_LABELS: Record<BillingDocumentKind, string> = {
  wholesaler_invoice: "問屋への請求書",
  maker_purchase_order: "メーカーへの発注書",
  minimum_fee_invoice: "最低手数料の差額請求",
};

const selectClassName =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50";

function formatYen(amount: number) {
  return `${amount.toLocaleString("ja-JP")}円`;
}

// freeeの認可画面から戻ってきたときの結果（URLの ?freee=...）に対応する案内。
const FREEE_RESULT_MESSAGES: Record<string, { tone: "info" | "error"; text: string }> = {
  connected: { tone: "info", text: "freeeに接続しました。" },
  forbidden: { tone: "error", text: "freeeへの接続は管理者だけが行えます。" },
  "not-configured": { tone: "error", text: "freee連携の環境変数がまだ設定されていません。" },
  "invalid-state": { tone: "error", text: "接続の確認に失敗しました。もう一度「freeeに接続する」からやり直してください。" },
  "wrong-company": {
    tone: "error",
    text: "設定した事業所とは別の事業所で認可されたため、接続を保存しませんでした。事業所を選び直してください。",
  },
  failed: { tone: "error", text: "freeeへの接続に失敗しました。時間をおいてやり直してください。" },
};

export function BillingPanel() {
  const searchParams = useSearchParams();
  const freeeResultCode = searchParams.get("freee") ?? "";
  const freeeResult = FREEE_RESULT_MESSAGES[freeeResultCode] ?? null;
  const authorizedCompanyId = /^\d+$/.test(searchParams.get("company") ?? "") ? searchParams.get("company") : null;
  const [tab, setTab] = useState<BillingTab>(freeeResult ? "settings" : "documents");
  // 対象月はここで持つ。設定タブを見て戻ってきても、見ていた月のままにするため。
  const [month, setMonth] = useState(() => jstCurrentMonth());

  return (
    <section className="grid gap-4">
      {freeeResult ? (
        <Notice tone={freeeResult.tone}>
          {freeeResult.text}
          {freeeResultCode === "wrong-company" && authorizedCompanyId
            ? `（いま認可された事業所のID: ${authorizedCompanyId}。設定の FREEE_COMPANY_ID と違います）`
            : ""}
        </Notice>
      ) : null}
      <div className="flex gap-2">
        <Button
          variant={tab === "documents" ? "default" : "outline"}
          onClick={() => setTab("documents")}
        >
          帳票
        </Button>
        <Button
          variant={tab === "settings" ? "default" : "outline"}
          onClick={() => setTab("settings")}
        >
          設定
        </Button>
      </div>
      {tab === "documents" ? <BillingDocumentsTab month={month} setMonth={setMonth} /> : <BillingSettingsTab />}
    </section>
  );
}

/* ---------------------------------- 帳票 ---------------------------------- */

function BillingDocumentsTab({ month, setMonth }: { month: string; setMonth: (month: string) => void }) {
  const [preview, setPreview] = useState<BillingPreviewData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<SyncSummary | null>(null);
  const [syncError, setSyncError] = useState("");

  useEffect(() => {
    if (!month) {
      return;
    }

    let cancelled = false;

    async function load() {
      setIsLoading(true);
      setError("");

      const result = await previewMonthlyBilling(month);

      if (cancelled) {
        return;
      }

      if (result.ok) {
        setPreview(result.data);
      } else {
        setPreview(null);
        setError(result.message);
      }

      setIsLoading(false);
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [month, reloadCount]);

  const blockedCount = preview?.documents.filter((document) => document.blocked).length ?? 0;
  const creatableCount = preview?.documents.filter((document) => !document.blocked).length ?? 0;
  const freee = preview?.freee ?? null;
  const canSync = Boolean(freee?.configured && freee.connected && freee.writeEnabled);

  async function sync() {
    if (
      !window.confirm(
        `${month} 分の帳票をfreeeに作成・更新します。作成を止める帳票（${blockedCount}件）は対象外です。よろしいですか？`,
      )
    ) {
      return;
    }

    setIsSyncing(true);
    setSyncError("");
    setSyncResult(null);

    const result = await syncMonthlyBilling(month);

    if (result.ok) {
      setSyncResult(result.data);
    } else {
      setSyncError(result.message);
    }

    setIsSyncing(false);
    setReloadCount((count) => count + 1);
  }

  // 二重かもしれない帳票がfreeeにあると分かったうえで、その1枚だけを作る。
  async function createAnyway(document: BillingDocumentDraft) {
    if (!document.billingPartnerId) {
      return;
    }

    if (
      !window.confirm(
        `${document.partnerName} 宛ての帳票（合計 ${formatYen(document.totalAmount)}）を、freeeに新しく作成します。freeeにある帳票と二重にならないことを確かめましたか？`,
      )
    ) {
      return;
    }

    setIsSyncing(true);
    setSyncError("");
    setSyncResult(null);

    const result = await syncMonthlyBilling(
      month,
      { kind: document.kind, billingPartnerId: document.billingPartnerId, clientId: document.clientId },
      { acknowledgeExisting: true },
    );

    if (result.ok) {
      setSyncResult(result.data);
    } else {
      setSyncError(result.message);
    }

    setIsSyncing(false);
    setReloadCount((count) => count + 1);
  }

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">対象月の帳票</CardTitle>
          <CardDescription>
            発送済みの受注（到着指定日の月）と返品（伝票日付の月）から計算した内容です。
            freeeには「送付待ち」で作成されます。取引先への送付は、内容を確認してからfreeeの画面で行ってください。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <Field className="w-[200px]">
              <FieldLabel>対象月</FieldLabel>
              <Input
                type="month"
                value={month}
                onChange={(event) => {
                  setMonth(event.target.value);
                  setSyncResult(null);
                  setSyncError("");
                }}
              />
            </Field>
            <Button onClick={() => void sync()} disabled={!canSync || isSyncing || isLoading || creatableCount === 0}>
              {isSyncing ? "freeeに作成中…" : "freeeに作成・更新する"}
            </Button>
          </div>
          {freee && !canSync ? <Notice tone="warn">{describeFreeeStatus(freee)}</Notice> : null}
          {isSyncing ? (
            <p className="text-sm text-muted-foreground">
              freeeの呼び出し回数に上限があるため、帳票1件につき数秒かかります。画面を閉じずにお待ちください。
            </p>
          ) : null}
          {syncError ? <Notice tone="error">{syncError}</Notice> : null}
          {syncResult ? <SyncResultNotice summary={syncResult} /> : null}
          {isLoading ? <p className="text-sm text-muted-foreground">計算しています…</p> : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
          {preview && !isLoading ? (
            <p className="text-sm">
              帳票 {preview.documents.length}件
              {blockedCount > 0 ? `（うち作成を止めるもの ${blockedCount}件）` : ""}
            </p>
          ) : null}
          {preview?.globalIssues.map((issue) => (
            <Notice key={issue.message} tone="warn">
              {issue.message}
            </Notice>
          ))}
        </CardContent>
      </Card>

      {preview && preview.clientSummaries.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">メーカーごとの集計</CardTitle>
            <CardDescription>
              発注額は 下代金額 − 返品 − FBP手数料 です。FBP手数料は返品分を引いた月合計を四捨五入します。
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <Table className="min-w-[760px]">
              <TableHeader>
                <TableRow>
                  <TableHead>メーカー</TableHead>
                  <TableHead className="text-right">下代金額</TableHead>
                  <TableHead className="text-right">返品</TableHead>
                  <TableHead className="text-right">FBP手数料</TableHead>
                  <TableHead className="text-right">発注額（税抜）</TableHead>
                  <TableHead className="text-right">最低手数料の差額</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.clientSummaries.map((summary) => (
                  <TableRow key={summary.clientId}>
                    <TableCell>{preview.clientNames[summary.clientId] ?? summary.clientId}</TableCell>
                    <TableCell className="text-right">{formatYen(summary.salesWholesale)}</TableCell>
                    <TableCell className="text-right">
                      {summary.returnsWholesale > 0 ? `−${formatYen(summary.returnsWholesale)}` : "0円"}
                    </TableCell>
                    <TableCell className="text-right">{formatYen(summary.feeTotal)}</TableCell>
                    <TableCell className="text-right">{formatYen(summary.payoutTotal)}</TableCell>
                    <TableCell className="text-right">
                      {summary.minimumFeeApplies ? formatYen(summary.minimumFeeShortfall) : "対象外"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {preview && !isLoading && preview.documents.length === 0 && !error ? (
        <Card>
          <CardContent className="text-sm text-muted-foreground">
            この月に作成する帳票はありません。
          </CardContent>
        </Card>
      ) : null}

      {preview?.documents.map((document) => (
        <BillingDocumentCard
          key={`${document.kind}:${document.billingPartnerId ?? ""}:${document.clientId ?? ""}`}
          document={document}
          state={
            preview.documentStates[
              `${document.kind}|${document.billingPartnerId ?? ""}|${document.clientId ?? ""}`
            ] ?? null
          }
          canCreateAnyway={canSync && !isSyncing}
          onCreateAnyway={() => void createAnyway(document)}
        />
      ))}
    </div>
  );
}

function describeFreeeStatus(freee: FreeeConnectionStatus) {
  if (!freee.configured) {
    return `freee連携の設定がまだ済んでいません（未設定: ${freee.missingVariables.join("、")}）。内容の確認だけができます。`;
  }

  if (!freee.connected) {
    return "freeeにまだ接続していません。「設定」タブからfreeeに接続してください。";
  }

  return "この環境ではfreeeへの作成が無効になっています（FREEE_WRITE_ENABLED が true の環境でだけ作成できます）。";
}

const SYNC_ACTION_LABELS: Record<SyncOutcome["action"], string> = {
  create: "作成",
  update: "更新",
  unchanged: "変更なし",
  cancel: "取消",
  needs_manual_cancel: "要確認",
  blocked: "作成せず",
  blocked_existing: "要確認",
  none: "対象なし",
  failed: "失敗",
  mismatch: "金額不一致",
  skipped_busy: "処理中のため見送り",
  not_auto: "対象外",
  duplicate_suspected: "二重の疑い",
};

function SyncResultNotice({ summary }: { summary: SyncSummary }) {
  const hasProblem = summary.outcomes.some((outcome) =>
    ["failed", "mismatch", "needs_manual_cancel", "blocked_existing", "duplicate_suspected"].includes(outcome.action),
  );

  return (
    <div
      className={`grid gap-1 rounded-md border px-3 py-2 text-sm ${
        hasProblem ? "border-amber-200 bg-amber-50 text-amber-900" : "border-sky-200 bg-sky-50 text-sky-900"
      }`}
    >
      <p className="font-medium">freeeへの作成・更新が終わりました。</p>
      {summary.outcomes.map((outcome, index) => (
        <p key={index}>
          【{SYNC_ACTION_LABELS[outcome.action]}】{DOCUMENT_KIND_LABELS[outcome.kind]}｜{outcome.partnerName}
          {outcome.freeeNumber ? `（${outcome.freeeNumber}）` : ""}：{outcome.message}
        </p>
      ))}
      {summary.remaining > 0 ? (
        <p>時間の上限に達したため、{summary.remaining}件が未処理です。もう一度ボタンを押すと続きから処理します。</p>
      ) : null}
    </div>
  );
}

function DocumentStateBadges({ state }: { state: BillingDocumentState | null }) {
  if (!state || state.state === "none") {
    return <Badge variant="secondary">freee未作成</Badge>;
  }

  if (state.state === "cancelled") {
    return <Badge variant="secondary">freeeで取消済み</Badge>;
  }

  return (
    <>
      {state.state === "synced" ? (
        <Badge variant="secondary" className="border border-emerald-200 bg-emerald-100 text-emerald-900">
          freee作成済み{state.freeeNumber ? ` ${state.freeeNumber}` : ""}
        </Badge>
      ) : null}
      {state.state === "error" ? (
        <Badge variant="secondary" className="border border-red-200 bg-red-100 text-red-900">
          要確認
        </Badge>
      ) : null}
      {state.state === "in_progress" ? <Badge variant="secondary">作成中</Badge> : null}
      {state.sendingStatus === "sent" ? <Badge variant="secondary">送付済み</Badge> : null}
      {state.hasDiff ? (
        <Badge variant="secondary" className="border border-amber-200 bg-amber-100 text-amber-900">
          差分あり
        </Badge>
      ) : null}
    </>
  );
}

function BillingDocumentCard({
  document,
  state,
  canCreateAnyway,
  onCreateAnyway,
}: {
  document: BillingDocumentDraft;
  state: BillingDocumentState | null;
  canCreateAnyway: boolean;
  onCreateAnyway: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  // freeeにまだ作っておらず、人が確かめてもいない間だけ、二重の疑いを出す。
  const duplicates =
    state && state.state !== "synced" && state.state !== "in_progress" && !state.duplicateAcknowledgedAt
      ? state.suspectedDuplicates
      : [];
  const hasSameAmount = duplicates.some((duplicate) => duplicate.sameAmount);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
          <Badge variant="secondary">{DOCUMENT_KIND_LABELS[document.kind]}</Badge>
          <span>{document.partnerName}</span>
          {document.blocked ? (
            <Badge variant="secondary" className="border border-red-200 bg-red-100 text-red-900">
              作成を止めます
            </Badge>
          ) : null}
          <DocumentStateBadges state={state} />
          {state?.freeeUrl ? (
            <a
              href={state.freeeUrl}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-normal text-primary underline underline-offset-4"
            >
              freeeで開く
            </a>
          ) : null}
        </CardTitle>
        <CardDescription>
          税抜 {formatYen(document.amountExcludingTax)} ／ 消費税 {formatYen(document.taxAmount)} ／ 合計{" "}
          {formatYen(document.totalAmount)}（{document.lines.length}行）
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {state?.documentDateOverride || state?.paymentDateOverride ? (
          <p className="text-sm text-muted-foreground">
            この帳票は日付を例外的に指定しています（
            {[
              state.documentDateOverride ? `${document.kind === "maker_purchase_order" ? "発注日" : "請求日"} ${state.documentDateOverride}` : "",
              state.paymentDateOverride ? `入金期日 ${state.paymentDateOverride}` : "",
            ]
              .filter(Boolean)
              .join("／")}
            ）。作り直しても、この日付のままです。
          </p>
        ) : null}
        {state?.hasDiff ? (
          <Notice tone="warn">
            freeeに作成したあとで内容が変わっています。「freeeに作成・更新する」を押すと、freeeの帳票を今の内容に更新します。
          </Notice>
        ) : null}
        {state?.updatedAfterSentAt ? (
          <Notice tone="warn">送付済みの帳票を後から更新しています。取引先へ送り直したか確認してください。</Notice>
        ) : null}
        {duplicates.length > 0 ? (
          <div className="grid gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
            <p className="font-medium">
              {hasSameAmount
                ? "同じ取引先・同じ金額の帳票がfreeeにあります。二重になる可能性が高いため、作成を止めています。"
                : "同じ取引先の帳票がfreeeにあります。二重にならないか確かめるため、作成を止めています。"}
            </p>
            <ul className="grid gap-1">
              {duplicates.map((duplicate) => (
                <li key={duplicate.id}>
                  {duplicate.number || "番号なし"}・{duplicate.date}・{formatYen(duplicate.totalAmount)}
                  {duplicate.sameAmount ? "（金額が同じ）" : ""}
                  {duplicate.url ? (
                    <>
                      {" "}
                      <a href={duplicate.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                        freeeで開く
                      </a>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
            <p>
              この月の請求を手で作ってあるなら、アプリでは作らないでください。別の内容の帳票だと確かめたときだけ、下のボタンで作成できます。
            </p>
            <div>
              <Button variant="outline" size="sm" disabled={!canCreateAnyway} onClick={onCreateAnyway}>
                二重ではないので、それでも作る
              </Button>
            </div>
          </div>
        ) : null}
        {state?.state === "error" && state.lastError && duplicates.length === 0 ? (
          <Notice tone="error">{state.lastError}</Notice>
        ) : null}
        {document.issues.map((issue) => (
          <IssueNotice key={`${issue.code}:${issue.message}`} issue={issue} />
        ))}
        {document.taxBreakdown.length > 1 ? (
          <p className="text-sm text-muted-foreground">
            {document.taxBreakdown
              .map(
                (entry) =>
                  `${entry.taxRatePercent}%対象 ${formatYen(entry.amountExcludingTax)}（税 ${formatYen(entry.tax)}）`,
              )
              .join(" ／ ")}
          </p>
        ) : null}
        {document.lines.length > 0 ? (
          <div>
            <Button variant="outline" size="sm" onClick={() => setIsOpen((current) => !current)}>
              {isOpen ? "明細を閉じる" : "明細を見る"}
            </Button>
          </div>
        ) : null}
        {isOpen ? (
          <div className="overflow-x-auto">
            <Table className="min-w-[760px]">
              <TableHeader>
                <TableRow>
                  <TableHead>摘要</TableHead>
                  <TableHead>取引日</TableHead>
                  <TableHead className="text-right">数量</TableHead>
                  <TableHead className="text-right">単価</TableHead>
                  <TableHead className="text-right">税率</TableHead>
                  <TableHead className="text-right">金額（税抜）</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {document.lines.map((line, index) => (
                  <TableRow key={`${index}:${line.description}`}>
                    <TableCell>{line.description}</TableCell>
                    <TableCell>{line.salesDate ?? "-"}</TableCell>
                    <TableCell className="text-right">{line.qty.toLocaleString("ja-JP")}</TableCell>
                    <TableCell className="text-right">{formatUnitPriceMilli(line.unitPriceMilli)}</TableCell>
                    <TableCell className="text-right">{line.taxRatePercent}%</TableCell>
                    <TableCell className="text-right">{formatYen(line.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/* ---------------------------------- 設定 ---------------------------------- */

function BillingSettingsTab() {
  const [settings, setSettings] = useState<BillingSettingsData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [freeePartners, setFreeePartners] = useState<FreeePartnerOption[]>([]);
  const [freeePartnersMessage, setFreeePartnersMessage] = useState("");

  const [reloadCount, setReloadCount] = useState(0);

  // 宛先を名前で選べるよう、freeeの取引先の一覧を読む。読めないときは、登録済みの宛先だけで動かす。
  useEffect(() => {
    let cancelled = false;

    async function load() {
      const result = await readFreeePartners();

      if (cancelled) {
        return;
      }

      if (result.ok) {
        setFreeePartners(result.data);
      } else {
        setFreeePartnersMessage(result.message);
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const result = await readBillingSettings();

      if (cancelled) {
        return;
      }

      if (result.ok) {
        setSettings(result.data);
        setError("");
      } else {
        setSettings(null);
        setError(result.message);
      }

      setIsLoading(false);
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [reloadCount]);

  // 保存系の操作をまとめて扱う。成功したら設定を読み直す。
  const run = useCallback(async (action: () => Promise<{ ok: boolean; message?: string }>) => {
    const result = await action();

    setNotice(result.message ?? (result.ok ? "保存しました。" : "保存できませんでした。"));

    if (result.ok) {
      setReloadCount((count) => count + 1);
    }

    return result.ok;
  }, []);

  if (isLoading) {
    return <p className="text-sm text-muted-foreground">設定を読み込んでいます…</p>;
  }

  if (error || !settings) {
    return <Notice tone="error">{error || "設定を読めませんでした。"}</Notice>;
  }

  const partnerOptions = mergePartnerOptions(freeePartners, settings.partners);

  return (
    <div className="grid gap-4">
      {notice ? <Notice tone="info">{notice}</Notice> : null}
      <FreeeConnectionCard />
      {freeePartnersMessage ? (
        <Notice tone="warn">{freeePartnersMessage} いまは、登録済みの取引先だけを選べます。</Notice>
      ) : null}
      <WholesalerSettings settings={settings} run={run} partnerOptions={partnerOptions} />
      <SupplierSettings settings={settings} run={run} />
      <MakerSettings settings={settings} run={run} partnerOptions={partnerOptions} />
    </div>
  );
}

/** freeeから読んだ取引先に、登録済みの宛先（freeeから読めなかったときの分）を足して、名前順に並べる。 */
function mergePartnerOptions(freeePartners: FreeePartnerOption[], registered: BillingPartnerSetting[]) {
  const options = new Map(freeePartners.map((partner) => [partner.id, partner]));

  for (const partner of registered) {
    if (partner.freeePartnerId !== null && !options.has(partner.freeePartnerId)) {
      options.set(partner.freeePartnerId, { id: partner.freeePartnerId, name: partner.name });
    }
  }

  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name, "ja"));
}

type RunAction = (action: () => Promise<{ ok: boolean; message?: string }>) => Promise<boolean>;

function FreeeConnectionCard() {
  const [status, setStatus] = useState<(FreeeConnectionStatus & { isAdmin: boolean }) | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const result = await readFreeeConnectionStatus();

      if (cancelled) {
        return;
      }

      if (result.ok) {
        setStatus(result.data);
      } else {
        setError(result.message);
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, []);

  // 正常につながっていて、作成もできる状態なら、見る必要が無いので何も出さない。
  if (status?.configured && status.connected && !status.lastError && status.writeEnabled && !error) {
    return null;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">freeeとの接続</CardTitle>
        <CardDescription>
          請求書・発注書を作成するfreeeの事業所に接続します。接続は管理者が1回行えば、その後は自動で更新されます。
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error ? <Notice tone="error">{error}</Notice> : null}
        {status && !status.configured ? (
          <Notice tone="warn">
            freee連携の環境変数がまだ設定されていません（未設定: {status.missingVariables.join("、")}）。
          </Notice>
        ) : null}
        {status?.configured ? (
          <p className="text-sm">
            {status.connected
              ? `接続済みです${status.connectedByName ? `（接続した人: ${status.connectedByName}）` : ""}。`
              : "まだ接続していません。"}
            {status.writeEnabled ? "" : " この環境ではfreeeへの作成は無効です（内容の確認だけができます）。"}
          </p>
        ) : null}
        {status?.lastError ? (
          <Notice tone="error">前回のトークン更新でエラーが出ています: {status.lastError}</Notice>
        ) : null}
        {status?.configured && status.connected && !status.lastError ? (
          <p className="text-sm text-muted-foreground">
            接続は自動で更新されるので、ふだんは何もする必要はありません。接続が切れたときだけ、ここにつなぎ直すボタンが出ます。
          </p>
        ) : null}
        {/* つなぎ直しのボタンは、まだ接続していないときと、接続の更新に失敗しているときだけ出す。 */}
        {status?.configured && status.isAdmin && (!status.connected || Boolean(status.lastError)) ? (
          <div>
            <a
              href="/api/freee/authorize"
              className="inline-flex h-8 items-center rounded-lg border border-border bg-background px-2.5 text-sm font-medium hover:bg-muted"
            >
              {status.connected ? "freeeに接続し直す" : "freeeに接続する"}
            </a>
          </div>
        ) : null}
        {status?.configured && !status.isAdmin ? (
          <p className="text-sm text-muted-foreground">freeeへの接続は管理者だけが行えます。</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

const rowLabelClassName = "text-xs font-medium text-muted-foreground";

/** 問屋への請求書の宛先。freeeの取引先を名前で選び、入金期日を選ぶだけ。変えた時点で保存する。 */
function WholesalerSettings({
  settings,
  run,
  partnerOptions,
}: {
  settings: BillingSettingsData;
  run: RunAction;
  partnerOptions: FreeePartnerOption[];
}) {
  const wholesalers = settings.partners.filter((partner) => partner.kind === "wholesaler");
  const usedIds = new Set(wholesalers.map((partner) => partner.freeePartnerId));
  const addable = partnerOptions.filter((option) => !usedIds.has(option.id));
  const columns = "grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_auto_auto] items-center gap-2";

  function save(
    partner: BillingPartnerSetting,
    next: { freeePartnerId?: number | null; paymentMonthOffset?: number; autoCreateEnabled?: boolean },
  ) {
    const freeePartnerId = next.freeePartnerId === undefined ? partner.freeePartnerId : next.freeePartnerId;
    const option = partnerOptions.find((candidate) => candidate.id === freeePartnerId);

    return run(() =>
      saveBillingPartner({
        id: partner.id,
        kind: "wholesaler",
        name: option?.name ?? partner.name,
        freeePartnerId,
        paymentMonthOffset: next.paymentMonthOffset ?? partner.paymentMonthOffset ?? 1,
        paymentDay: 31,
        // 返品伝票の読み取り方は画面に出さない。今の設定をそのまま保つ。
        returnSlipFormat: partner.returnSlipFormat,
        autoCreateEnabled: next.autoCreateEnabled ?? partner.autoCreateEnabled,
      }),
    );
  }

  function add(freeePartnerId: number) {
    const option = partnerOptions.find((candidate) => candidate.id === freeePartnerId);

    if (!option) {
      return;
    }

    return run(() =>
      saveBillingPartner({
        kind: "wholesaler",
        name: option.name,
        freeePartnerId: option.id,
        paymentMonthOffset: 1,
        paymentDay: 31,
        returnSlipFormat: null,
        autoCreateEnabled: false,
      }),
    );
  }

  function remove(partner: BillingPartnerSetting) {
    if (window.confirm(`宛先「${partner.name}」を削除しますか？`)) {
      void run(() => deleteBillingPartner(partner.id));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">請求書の宛先（問屋）</CardTitle>
        <CardDescription>
          freeeの取引先を、名前の一部を入力して選びます。選んだ時点で保存されます。
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        {wholesalers.length > 0 ? (
          <div className={columns}>
            <span className={rowLabelClassName}>freeeの取引先</span>
            <span className={rowLabelClassName}>入金期日</span>
            <span className={rowLabelClassName}>自動作成</span>
            <span />
          </div>
        ) : null}
        {wholesalers.map((partner) => (
          <div key={partner.id} className={columns}>
            <PartnerPicker
              label={`${partner.name} のfreeeの取引先`}
              options={addable}
              selectedName={
                partner.freeePartnerId === null
                  ? null
                  : (partnerOptions.find((option) => option.id === partner.freeePartnerId)?.name ?? partner.name)
              }
              emptyText={`${partner.name}（取引先が未設定）`}
              onPick={(option) => void save(partner, { freeePartnerId: option.id })}
            />
            <select
              aria-label="入金期日"
              className={selectClassName}
              value={partner.paymentMonthOffset === 2 ? "2" : "1"}
              onChange={(event) => void save(partner, { paymentMonthOffset: Number(event.target.value) })}
            >
              <option value="1">翌月末</option>
              <option value="2">翌々月末</option>
            </select>
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={partner.autoCreateEnabled}
                onChange={(event) => void save(partner, { autoCreateEnabled: event.target.checked })}
              />
              する
            </label>
            <Button variant="outline" size="sm" onClick={() => remove(partner)}>
              削除
            </Button>
          </div>
        ))}
        <div className="max-w-md">
          <PartnerPicker
            label="追加する宛先のfreeeの取引先"
            options={addable}
            selectedName={null}
            emptyText=""
            openLabel="＋ 宛先を追加"
            onPick={(option) => add(option.id)}
          />
        </div>
      </CardContent>
    </Card>
  );
}

/** 名前の一部で探すときに、全角・半角や大文字・小文字の違いを無視する。 */
function normalizeForSearch(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

const PARTNER_PICKER_MAX_RESULTS = 8;

/**
 * freeeの取引先を、名前の一部を入力して選ぶ欄。
 * 取引先は外注先なども含めて数が多いので、一覧は出さず、入力した文字を含むものだけを出す。
 * 選んだあとは、名前と「変更」だけを出す。
 */
function PartnerPicker({
  label,
  options,
  selectedName,
  emptyText,
  openLabel = "取引先を選ぶ",
  onPick,
  onClear,
}: {
  label: string;
  options: FreeePartnerOption[];
  /** いま選ばれている取引先の名前。未設定なら null。 */
  selectedName: string | null;
  /** 未設定のときに出す文言。 */
  emptyText: string;
  openLabel?: string;
  onPick: (option: FreeePartnerOption) => void;
  /** 渡すと、選んだ取引先を外す「外す」が出る。 */
  onClear?: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");

  function close() {
    setIsOpen(false);
    setQuery("");
  }

  if (!isOpen) {
    return (
      <div className="flex min-w-0 items-center gap-2 text-sm">
        {selectedName || emptyText ? (
          <span className={selectedName ? "min-w-0 truncate" : "min-w-0 truncate text-muted-foreground"}>
            {selectedName ?? emptyText}
          </span>
        ) : null}
        <Button variant="outline" size="sm" onClick={() => setIsOpen(true)}>
          {selectedName ? "変更" : openLabel}
        </Button>
      </div>
    );
  }

  const keyword = normalizeForSearch(query);
  const matches = keyword ? options.filter((option) => normalizeForSearch(option.name).includes(keyword)) : [];

  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          aria-label={label}
          placeholder="取引先の名前の一部を入力（例: 大山）"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              close();
            }
          }}
        />
        {onClear && selectedName ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onClear();
              close();
            }}
          >
            外す
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" onClick={close}>
          やめる
        </Button>
      </div>
      {keyword ? (
        matches.length > 0 ? (
          <ul className="grid gap-1">
            {matches.slice(0, PARTNER_PICKER_MAX_RESULTS).map((option) => (
              <li key={option.id}>
                <button
                  type="button"
                  className="w-full rounded-md border border-border px-2.5 py-1.5 text-left text-sm hover:bg-muted"
                  onClick={() => {
                    onPick(option);
                    close();
                  }}
                >
                  {option.name}
                </button>
              </li>
            ))}
            {matches.length > PARTNER_PICKER_MAX_RESULTS ? (
              <li className="text-xs text-muted-foreground">
                ほかに{matches.length - PARTNER_PICKER_MAX_RESULTS}件あります。もう少し長く入力してください。
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            「{query}」を含む取引先は、freeeにありません。freeeに取引先を登録してから、この画面を開き直してください。
          </p>
        )
      ) : null}
    </div>
  );
}

const EXCLUDED_VALUE = "__excluded";

/** 卸先ごとの請求先。行ごとに、請求先の問屋か「請求しない」を1つ選ぶだけ。 */
function SupplierSettings({ settings, run }: { settings: BillingSettingsData; run: RunAction }) {
  const wholesalers = settings.partners.filter((partner) => partner.kind === "wholesaler");

  function update(supplier: BillingSupplierSetting, value: string) {
    const billingMode: BillingSupplierMode = value === "" ? "unset" : value === EXCLUDED_VALUE ? "excluded" : "invoice";

    void run(() =>
      updateSupplierBilling({
        supplierId: supplier.id,
        billingMode,
        billingPartnerId: billingMode === "invoice" ? value : null,
      }),
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">卸先ごとの請求先</CardTitle>
        <CardDescription>
          卸先の売上を、どの問屋あてに請求するかを選びます。同じ問屋を選んだ卸先は、1枚の請求書にまとまります。
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        {settings.suppliers.map((supplier) => (
          <div
            key={supplier.id}
            className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-center gap-2 text-sm"
          >
            <span>
              {supplier.name} × {supplier.clientName}
            </span>
            <select
              aria-label={`${supplier.name} × ${supplier.clientName} の請求先`}
              className={selectClassName}
              value={
                supplier.billingMode === "excluded"
                  ? EXCLUDED_VALUE
                  : supplier.billingMode === "invoice"
                    ? (supplier.billingPartnerId ?? "")
                    : ""
              }
              onChange={(event) => update(supplier, event.target.value)}
            >
              <option value="">選んでください</option>
              {wholesalers.map((partner) => (
                <option key={partner.id} value={partner.id}>
                  {partner.name}
                </option>
              ))}
              <option value={EXCLUDED_VALUE}>請求しない</option>
            </select>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** メーカーの発注書・最低保証金の宛先。freeeの取引先を直接選び、最低保証金の開始月を入れるだけ。 */
function MakerSettings({
  settings,
  run,
  partnerOptions,
}: {
  settings: BillingSettingsData;
  run: RunAction;
  partnerOptions: FreeePartnerOption[];
}) {
  const partnersById = new Map(settings.partners.map((partner) => [partner.id, partner]));
  const columns = "grid grid-cols-[minmax(0,1.2fr)_minmax(0,1.3fr)_minmax(0,1fr)_auto] items-center gap-2 text-sm";

  function choosePartner(client: BillingClient, option: FreeePartnerOption | null) {
    return run(() =>
      setClientFreeePartner({
        clientId: client.id,
        freeePartnerId: option ? option.id : null,
        freeePartnerName: option?.name ?? "",
      }),
    );
  }

  function changeStartMonth(client: BillingClient, value: string) {
    const startMonth = value || null;
    // 終了月は画面に出さない。開始月より前になってしまう場合だけ外す。
    const endMonth =
      startMonth && client.minimumFeeEndMonth && client.minimumFeeEndMonth < startMonth
        ? null
        : client.minimumFeeEndMonth;

    void run(() =>
      updateClientBilling({
        clientId: client.id,
        billingPartnerId: client.billingPartnerId,
        minimumFeeStartMonth: startMonth,
        minimumFeeEndMonth: endMonth,
      }),
    );
  }

  function changeAutoCreate(partner: BillingPartnerSetting, autoCreateEnabled: boolean) {
    void run(() =>
      saveBillingPartner({
        id: partner.id,
        kind: "maker",
        name: partner.name,
        freeePartnerId: partner.freeePartnerId,
        paymentMonthOffset: null,
        paymentDay: null,
        returnSlipFormat: null,
        autoCreateEnabled,
      }),
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">メーカーの宛先</CardTitle>
        <CardDescription>
          発注書と最低保証金の宛先です。最低保証金を請求しないメーカーは、開始月を空のままにします。
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2">
        <div className={columns}>
          <span className={rowLabelClassName}>メーカー</span>
          <span className={rowLabelClassName}>freeeの取引先</span>
          <span className={rowLabelClassName}>最低保証金の開始月</span>
          <span className={rowLabelClassName}>自動作成</span>
        </div>
        {settings.clients.map((client) => {
          const partner = client.billingPartnerId ? partnersById.get(client.billingPartnerId) : undefined;

          return (
            <div key={client.id} className={columns}>
              <span>{client.name}</span>
              <PartnerPicker
                label={`${client.name} のfreeeの取引先`}
                options={partnerOptions}
                selectedName={
                  partner && partner.freeePartnerId !== null
                    ? (partnerOptions.find((option) => option.id === partner.freeePartnerId)?.name ?? partner.name)
                    : null
                }
                emptyText={partner ? `${partner.name}（取引先が未設定）` : "未設定"}
                onPick={(option) => void choosePartner(client, option)}
                onClear={partner ? () => void choosePartner(client, null) : undefined}
              />
              <Input
                type="month"
                aria-label={`${client.name} の最低保証金の開始月`}
                value={client.minimumFeeStartMonth ?? ""}
                onChange={(event) => changeStartMonth(client, event.target.value)}
              />
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  disabled={!partner}
                  checked={partner?.autoCreateEnabled ?? false}
                  onChange={(event) => partner && changeAutoCreate(partner, event.target.checked)}
                />
                する
              </label>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

/* ---------------------------------- 共通 ---------------------------------- */

function IssueNotice({ issue }: { issue: BillingIssue }) {
  return <Notice tone={issue.severity === "block" ? "error" : "warn"}>{issue.message}</Notice>;
}

function Notice({ tone, children }: { tone: "error" | "warn" | "info"; children: React.ReactNode }) {
  const className =
    tone === "error"
      ? "border-red-200 bg-red-50 text-red-900"
      : tone === "warn"
        ? "border-amber-200 bg-amber-50 text-amber-900"
        : "border-sky-200 bg-sky-50 text-sky-900";

  return <p className={`rounded-md border px-3 py-2 text-sm ${className}`}>{children}</p>;
}
