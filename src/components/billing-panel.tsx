"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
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
import { jstCurrentMonth, lastBusinessDayOfMonth } from "@/lib/business-days";
import type { SyncOutcome, SyncSummary } from "@/lib/billing/sync";
import type {
  BillingDocumentState,
  BillingPartnerKind,
  BillingPartnerSetting,
  BillingPreviewData,
  BillingSettingsData,
  BillingSupplierSetting,
  FreeeConnectionStatus,
} from "@/lib/billing/types";
import { formatUnitPriceMilli } from "@/lib/freee-rounding";
import type {
  BillingClient,
  BillingDocumentDraft,
  BillingDocumentKind,
  BillingIssue,
  BillingSupplierMode,
} from "@/lib/monthly-billing";
import { formatPaymentTerms } from "@/lib/payment-terms";
import {
  previewMonthlyBilling,
  readFreeeConnectionStatus,
  syncMonthlyBilling,
} from "@/lib/supabase/billing-actions";
import {
  deleteBillingPartner,
  deleteCompanyHoliday,
  readBillingSettings,
  saveBillingPartner,
  saveCompanyHoliday,
  updateClientBilling,
  updateSupplierBilling,
} from "@/lib/supabase/billing-settings-actions";

type BillingTab = "documents" | "settings";

const DOCUMENT_KIND_LABELS: Record<BillingDocumentKind, string> = {
  wholesaler_invoice: "問屋への請求書",
  maker_purchase_order: "メーカーへの発注書",
  minimum_fee_invoice: "最低手数料の差額請求",
};

const PARTNER_KIND_LABELS: Record<BillingPartnerKind, string> = {
  wholesaler: "問屋",
  maker: "メーカー",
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
          {preview?.lastBusinessDay ? (
            <p className="text-sm text-muted-foreground">
              この月の最終営業日（自動作成の予定日）は {preview.lastBusinessDay} です。
            </p>
          ) : null}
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

  const [reloadCount, setReloadCount] = useState(0);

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

  return (
    <div className="grid gap-4">
      {notice ? <Notice tone="info">{notice}</Notice> : null}
      <FreeeConnectionCard />
      <PartnerSettings settings={settings} run={run} />
      <SupplierSettings settings={settings} run={run} />
      <ClientSettings settings={settings} run={run} />
      <HolidaySettings settings={settings} run={run} />
    </div>
  );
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

type PartnerDraft = {
  id?: string;
  kind: BillingPartnerKind;
  name: string;
  freeePartnerId: string;
  paymentMonthOffset: string;
  paymentDay: string;
  returnSlipFormat: "" | "oyama";
  autoCreateEnabled: boolean;
};

function toPartnerDraft(partner?: BillingPartnerSetting): PartnerDraft {
  return {
    id: partner?.id,
    kind: partner?.kind ?? "wholesaler",
    name: partner?.name ?? "",
    freeePartnerId: partner?.freeePartnerId?.toString() ?? "",
    paymentMonthOffset: partner?.paymentMonthOffset?.toString() ?? "",
    paymentDay: partner?.paymentDay?.toString() ?? "",
    returnSlipFormat: partner?.returnSlipFormat ?? "",
    autoCreateEnabled: partner?.autoCreateEnabled ?? false,
  };
}

function toNullableInteger(value: string) {
  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  const parsed = Number(trimmed);

  return Number.isInteger(parsed) ? parsed : Number.NaN;
}

function PartnerSettings({ settings, run }: { settings: BillingSettingsData; run: RunAction }) {
  const [editing, setEditing] = useState<PartnerDraft | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  async function save() {
    if (!editing) {
      return;
    }

    setIsSaving(true);

    const saved = await run(() =>
      saveBillingPartner({
        id: editing.id,
        kind: editing.kind,
        name: editing.name,
        freeePartnerId: toNullableInteger(editing.freeePartnerId),
        paymentMonthOffset: editing.kind === "wholesaler" ? toNullableInteger(editing.paymentMonthOffset) : null,
        paymentDay: editing.kind === "wholesaler" ? toNullableInteger(editing.paymentDay) : null,
        returnSlipFormat: editing.kind === "wholesaler" && editing.returnSlipFormat ? editing.returnSlipFormat : null,
        autoCreateEnabled: editing.autoCreateEnabled,
      }),
    );

    setIsSaving(false);

    if (saved) {
      setEditing(null);
    }
  }

  async function remove(partner: BillingPartnerSetting) {
    if (!window.confirm(`宛先「${partner.name}」を削除しますか？`)) {
      return;
    }

    await run(() => deleteBillingPartner(partner.id));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">freeeの宛先</CardTitle>
        <CardDescription>
          請求書・発注書の宛先になるfreeeの取引先を登録します。問屋には入金期日（月末締めの何か月後の何日か）を設定します。
          日に31を入れると月末になります。自動作成は、過去の帳票と金額が合うことを確かめた宛先から有効にしてください。
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="overflow-x-auto">
          <Table className="min-w-[820px]">
            <TableHeader>
              <TableRow>
                <TableHead>種別</TableHead>
                <TableHead>名前</TableHead>
                <TableHead>freee取引先ID</TableHead>
                <TableHead>入金期日</TableHead>
                <TableHead>返品伝票の読取</TableHead>
                <TableHead>自動作成</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {settings.partners.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-muted-foreground">
                    宛先がまだ登録されていません。
                  </TableCell>
                </TableRow>
              ) : (
                settings.partners.map((partner) => (
                  <TableRow key={partner.id}>
                    <TableCell>{PARTNER_KIND_LABELS[partner.kind]}</TableCell>
                    <TableCell>{partner.name}</TableCell>
                    <TableCell className="font-mono text-xs">{partner.freeePartnerId ?? "未設定"}</TableCell>
                    <TableCell>
                      {partner.kind === "maker"
                        ? "-"
                        : partner.paymentMonthOffset !== null && partner.paymentDay !== null
                          ? formatPaymentTerms({
                              monthOffset: partner.paymentMonthOffset,
                              day: partner.paymentDay,
                            })
                          : "未設定"}
                    </TableCell>
                    <TableCell>{partner.returnSlipFormat === "oyama" ? "大山形式" : "-"}</TableCell>
                    <TableCell>{partner.autoCreateEnabled ? "する" : "しない"}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button variant="outline" size="sm" onClick={() => setEditing(toPartnerDraft(partner))}>
                          編集
                        </Button>
                        <Button variant="destructive" size="sm" onClick={() => void remove(partner)}>
                          削除
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>

        {editing ? (
          <div className="grid gap-3 rounded-lg border p-3 md:grid-cols-4">
            <Field>
              <FieldLabel>種別</FieldLabel>
              <select
                className={selectClassName}
                value={editing.kind}
                onChange={(event) => setEditing({ ...editing, kind: event.target.value as BillingPartnerKind })}
              >
                <option value="wholesaler">問屋</option>
                <option value="maker">メーカー</option>
              </select>
            </Field>
            <Field className="md:col-span-2">
              <FieldLabel>名前</FieldLabel>
              <Input value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} />
            </Field>
            <Field>
              <FieldLabel>freee取引先ID</FieldLabel>
              <Input
                inputMode="numeric"
                value={editing.freeePartnerId}
                onChange={(event) => setEditing({ ...editing, freeePartnerId: event.target.value })}
              />
            </Field>
            {editing.kind === "wholesaler" ? (
              <>
                <Field>
                  <FieldLabel>入金期日：何か月後</FieldLabel>
                  <Input
                    inputMode="numeric"
                    placeholder="翌月なら 1"
                    value={editing.paymentMonthOffset}
                    onChange={(event) => setEditing({ ...editing, paymentMonthOffset: event.target.value })}
                  />
                </Field>
                <Field>
                  <FieldLabel>入金期日：何日</FieldLabel>
                  <Input
                    inputMode="numeric"
                    placeholder="月末なら 31"
                    value={editing.paymentDay}
                    onChange={(event) => setEditing({ ...editing, paymentDay: event.target.value })}
                  />
                </Field>
                <Field>
                  <FieldLabel>返品伝票の読取</FieldLabel>
                  <select
                    className={selectClassName}
                    value={editing.returnSlipFormat}
                    onChange={(event) =>
                      setEditing({ ...editing, returnSlipFormat: event.target.value as "" | "oyama" })
                    }
                  >
                    <option value="">手入力のみ</option>
                    <option value="oyama">大山形式</option>
                  </select>
                </Field>
              </>
            ) : null}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={editing.autoCreateEnabled}
                onChange={(event) => setEditing({ ...editing, autoCreateEnabled: event.target.checked })}
              />
              最終営業日に自動作成する
            </label>
            <div className="flex gap-2 md:col-span-4">
              <Button onClick={() => void save()} disabled={isSaving}>
                {isSaving ? "保存中…" : "保存"}
              </Button>
              <Button variant="outline" onClick={() => setEditing(null)} disabled={isSaving}>
                キャンセル
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button variant="outline" onClick={() => setEditing(toPartnerDraft())}>
              宛先を追加
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SupplierSettings({ settings, run }: { settings: BillingSettingsData; run: RunAction }) {
  const wholesalers = settings.partners.filter((partner) => partner.kind === "wholesaler");

  async function update(
    supplier: BillingSupplierSetting,
    next: { billingMode: BillingSupplierMode; billingPartnerId: string | null },
  ) {
    // 「請求する」に切り替えただけで問屋が未選択のときは、選ばれるまで保存しない。
    if (next.billingMode === "invoice" && !next.billingPartnerId) {
      return;
    }

    await run(() =>
      updateSupplierBilling({
        supplierId: supplier.id,
        billingMode: next.billingMode,
        billingPartnerId: next.billingPartnerId,
      }),
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">卸先の請求先</CardTitle>
        <CardDescription>
          卸先はメーカーごとに登録されているので、どのfreeeの問屋宛てに請求するかを選びます。
          同じ問屋を選んだ卸先の売上は、1枚の請求書にまとまります。未設定のまま売上があると、帳票の画面で注意が出ます。
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table className="min-w-[720px]">
          <TableHeader>
            <TableRow>
              <TableHead>卸先</TableHead>
              <TableHead>メーカー</TableHead>
              <TableHead>請求</TableHead>
              <TableHead>請求先の問屋</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {settings.suppliers.map((supplier) => (
              <SupplierRow key={supplier.id} supplier={supplier} wholesalers={wholesalers} onUpdate={update} />
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function SupplierRow({
  supplier,
  wholesalers,
  onUpdate,
}: {
  supplier: BillingSupplierSetting;
  wholesalers: BillingPartnerSetting[];
  onUpdate: (
    supplier: BillingSupplierSetting,
    next: { billingMode: BillingSupplierMode; billingPartnerId: string | null },
  ) => Promise<void>;
}) {
  const [mode, setMode] = useState<BillingSupplierMode>(supplier.billingMode);
  const [partnerId, setPartnerId] = useState(supplier.billingPartnerId ?? "");

  return (
    <TableRow>
      <TableCell>{supplier.name}</TableCell>
      <TableCell>{supplier.clientName}</TableCell>
      <TableCell>
        <select
          className={selectClassName}
          value={mode}
          onChange={(event) => {
            const nextMode = event.target.value as BillingSupplierMode;

            setMode(nextMode);
            void onUpdate(supplier, { billingMode: nextMode, billingPartnerId: partnerId || null });
          }}
        >
          <option value="unset">未設定</option>
          <option value="invoice">請求する</option>
          <option value="excluded">請求しない</option>
        </select>
      </TableCell>
      <TableCell>
        <select
          className={selectClassName}
          value={partnerId}
          disabled={mode !== "invoice"}
          onChange={(event) => {
            setPartnerId(event.target.value);
            void onUpdate(supplier, { billingMode: mode, billingPartnerId: event.target.value || null });
          }}
        >
          <option value="">選んでください</option>
          {wholesalers.map((partner) => (
            <option key={partner.id} value={partner.id}>
              {partner.name}
            </option>
          ))}
        </select>
      </TableCell>
    </TableRow>
  );
}

function ClientSettings({ settings, run }: { settings: BillingSettingsData; run: RunAction }) {
  const makers = settings.partners.filter((partner) => partner.kind === "maker");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">メーカーの宛先と最低手数料</CardTitle>
        <CardDescription>
          発注書と最低手数料の差額請求の宛先を選びます。最低手数料（月額10万円・税抜）は、開始月から終了月までの月にだけ適用します。
          開始月が空なら適用しません。終了月が空なら、契約が続いているものとして適用し続けます。
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table className="min-w-[760px]">
          <TableHeader>
            <TableRow>
              <TableHead>メーカー</TableHead>
              <TableHead>freeeの宛先</TableHead>
              <TableHead>最低手数料の開始月</TableHead>
              <TableHead>最低手数料の終了月</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {settings.clients.map((client) => (
              <ClientRow key={client.id} client={client} makers={makers} run={run} />
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function ClientRow({
  client,
  makers,
  run,
}: {
  client: BillingClient;
  makers: BillingPartnerSetting[];
  run: RunAction;
}) {
  const [partnerId, setPartnerId] = useState(client.billingPartnerId ?? "");
  const [startMonth, setStartMonth] = useState(client.minimumFeeStartMonth ?? "");
  const [endMonth, setEndMonth] = useState(client.minimumFeeEndMonth ?? "");
  const isChanged =
    partnerId !== (client.billingPartnerId ?? "") ||
    startMonth !== (client.minimumFeeStartMonth ?? "") ||
    endMonth !== (client.minimumFeeEndMonth ?? "");

  return (
    <TableRow>
      <TableCell>{client.name}</TableCell>
      <TableCell>
        <select className={selectClassName} value={partnerId} onChange={(event) => setPartnerId(event.target.value)}>
          <option value="">未設定</option>
          {makers.map((partner) => (
            <option key={partner.id} value={partner.id}>
              {partner.name}
            </option>
          ))}
        </select>
      </TableCell>
      <TableCell>
        <Input type="month" value={startMonth} onChange={(event) => setStartMonth(event.target.value)} />
      </TableCell>
      <TableCell>
        <Input type="month" value={endMonth} onChange={(event) => setEndMonth(event.target.value)} />
      </TableCell>
      <TableCell className="text-right">
        <Button
          size="sm"
          disabled={!isChanged}
          onClick={() =>
            void run(() =>
              updateClientBilling({
                clientId: client.id,
                billingPartnerId: partnerId || null,
                minimumFeeStartMonth: startMonth || null,
                minimumFeeEndMonth: endMonth || null,
              }),
            )
          }
        >
          保存
        </Button>
      </TableCell>
    </TableRow>
  );
}

function HolidaySettings({ settings, run }: { settings: BillingSettingsData; run: RunAction }) {
  const [date, setDate] = useState("");
  const [name, setName] = useState("");
  const holidayDates = useMemo(() => settings.holidays.map((holiday) => holiday.date), [settings.holidays]);
  const currentMonth = jstCurrentMonth();
  const nextRunDate = lastBusinessDayOfMonth(currentMonth, holidayDates);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">会社の休業日</CardTitle>
        <CardDescription>
          最終営業日は、土日・祝日とここに登録した休業日を除いた月の最後の平日です。年末年始などを登録してください。
          今月（{currentMonth}）の最終営業日は {nextRunDate ?? "なし"} です。
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field className="w-[180px]">
            <FieldLabel>日付</FieldLabel>
            <Input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </Field>
          <Field className="w-[240px]">
            <FieldLabel>名前（任意）</FieldLabel>
            <Input value={name} placeholder="年末休業 など" onChange={(event) => setName(event.target.value)} />
          </Field>
          <Button
            disabled={!date}
            onClick={async () => {
              if (await run(() => saveCompanyHoliday({ date, name }))) {
                setDate("");
                setName("");
              }
            }}
          >
            追加
          </Button>
        </div>
        {settings.holidays.length === 0 ? (
          <p className="text-sm text-muted-foreground">休業日は登録されていません。</p>
        ) : (
          <Table className="max-w-[520px]">
            <TableBody>
              {settings.holidays.map((holiday) => (
                <TableRow key={holiday.date}>
                  <TableCell>{holiday.date}</TableCell>
                  <TableCell>{holiday.name}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => void run(() => deleteCompanyHoliday(holiday.date))}
                    >
                      削除
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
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
