"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileUploadButton } from "@/components/file-upload-button";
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
import { jstToday } from "@/lib/business-days";
import {
  checkReturnDraft,
  isValidDateString,
  isValidJan,
  type ParseReturnSlipResponse,
  type ParsedReturnSlipPage,
  type ReturnDraftLine,
  type ReturnProductCandidate,
} from "@/lib/return-slip";
import {
  createReturnSlipUrl,
  deleteReturn,
  lookupReturnProducts,
  readReturnsScreenData,
  registerReturn,
  type RegisteredReturn,
  type ReturnsScreenData,
} from "@/lib/supabase/return-actions";

// 返品の登録画面。伝票を読み取るか手入力で下書きを作り、原本と見比べて検算が通ったものだけ登録する。

type DraftLine = {
  jan: string;
  qty: string;
  unitPrice: string;
  amount: string;
  clientId: string;
};

type Draft = {
  key: string;
  source: "ocr" | "manual";
  slipNo: string;
  slipDate: string;
  lines: DraftLine[];
  notes: string[];
  fileName: string;
  storagePath: string | null;
  page: number | null;
};

const selectClassName =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50";

let draftSequence = 0;

function nextDraftKey() {
  draftSequence += 1;

  return `draft-${draftSequence}`;
}

function emptyLine(): DraftLine {
  return { jan: "", qty: "", unitPrice: "", amount: "", clientId: "" };
}

function formatYen(amount: number) {
  return `${amount.toLocaleString("ja-JP")}円`;
}

function toNumberOrNull(value: string) {
  const trimmed = value.trim().replaceAll(",", "");

  if (!trimmed) {
    return null;
  }

  const parsed = Number(trimmed);

  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function toDraftLines(lines: DraftLine[]): ReturnDraftLine[] {
  return lines.map((line) => ({
    jan: line.jan.trim(),
    qty: toNumberOrNull(line.qty),
    unitPrice: toNumberOrNull(line.unitPrice),
    amount: toNumberOrNull(line.amount),
    clientId: line.clientId || null,
  }));
}

function draftFromPage(page: ParsedReturnSlipPage, fileName: string, storagePath: string): Draft {
  const lines = page.parsed.lines.map((line) => ({
    jan: line.jan,
    qty: line.qty?.toString() ?? "",
    unitPrice: line.unitPrice?.toString() ?? "",
    amount: line.amount?.toString() ?? "",
    clientId: "",
  }));

  return {
    key: nextDraftKey(),
    source: "ocr",
    slipNo: page.parsed.slipNo,
    slipDate: page.parsed.slipDate,
    lines: lines.length > 0 ? lines : [emptyLine()],
    notes: page.parsed.notes,
    fileName,
    storagePath,
    page: page.page,
  };
}

async function requestSlipPages(body: FormData | string): Promise<ParseReturnSlipResponse> {
  try {
    const response = await fetch("/api/parse-return-slip", {
      method: "POST",
      body,
      headers: typeof body === "string" ? { "Content-Type": "application/json" } : undefined,
    });

    return (await response.json()) as ParseReturnSlipResponse;
  } catch (error) {
    return {
      ok: false,
      message: `返品伝票を読み取れませんでした: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function ReturnsPanel() {
  const [data, setData] = useState<ReturnsScreenData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [partnerId, setPartnerId] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [candidates, setCandidates] = useState<Record<string, ReturnProductCandidate[]>>({});
  const [isReading, setIsReading] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "warn" | "error"; text: string } | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const result = await readReturnsScreenData();

      if (cancelled) {
        return;
      }

      if (result.ok) {
        setData(result.data);
        setLoadError("");
        setPartnerId((current) => current || result.data.wholesalers[0]?.id || "");
      } else {
        setLoadError(result.message);
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [reloadCount]);

  // 下書きに出てくるJANのうち、まだ商品マスタを引いていないものを引く。
  const missingJans = useMemo(() => {
    const jans = new Set<string>();

    for (const draft of drafts) {
      for (const line of draft.lines) {
        const jan = line.jan.trim();

        if (isValidJan(jan) && !(jan in candidates)) {
          jans.add(jan);
        }
      }
    }

    return [...jans].sort();
  }, [candidates, drafts]);
  const missingJansKey = missingJans.join(",");

  useEffect(() => {
    if (!missingJansKey) {
      return;
    }

    let cancelled = false;
    const jans = missingJansKey.split(",");

    async function lookup() {
      const result = await lookupReturnProducts(jans);

      if (cancelled || !result.ok) {
        return;
      }

      // マスタに無いJANも「引いた結果、候補なし」として覚えておく。
      setCandidates((current) => ({
        ...current,
        ...Object.fromEntries(jans.map((jan) => [jan, result.data[jan] ?? []])),
      }));
    }

    void lookup();

    return () => {
      cancelled = true;
    };
  }, [missingJansKey]);

  const updateDraft = useCallback((key: string, patch: Partial<Draft>) => {
    setDrafts((current) => current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));
  }, []);

  const removeDraft = useCallback((key: string) => {
    setDrafts((current) => current.filter((draft) => draft.key !== key));
  }, []);

  async function handleFile(file: File | null) {
    setFileInputKey((current) => current + 1);

    if (!file) {
      return;
    }

    setIsReading(true);
    setNotice(null);

    const formData = new FormData();

    formData.set("file", file);

    const first = await requestSlipPages(formData);

    if (!first.ok) {
      setNotice({ tone: "error", text: first.message });
      setIsReading(false);
      return;
    }

    const pages = [...first.pages];
    const done = new Set(pages.map((page) => page.page));
    let failed = "";

    // 1回で読めるページ数に上限があるので、残りは小分けにして続けて読む。
    while (done.size < first.totalPages) {
      const rest = Array.from({ length: first.totalPages }, (_, index) => index + 1)
        .filter((page) => !done.has(page))
        .slice(0, 4);
      const next = await requestSlipPages(JSON.stringify({ storagePath: first.storagePath, pages: rest }));

      if (!next.ok) {
        failed = next.message;
        break;
      }

      if (next.pages.length === 0) {
        break;
      }

      for (const page of next.pages) {
        pages.push(page);
        done.add(page.page);
      }
    }

    setDrafts((current) => [
      ...current,
      ...pages
        .sort((a, b) => a.page - b.page)
        .map((page) => draftFromPage(page, first.fileName, first.storagePath)),
    ]);
    setNotice(
      failed
        ? { tone: "error", text: `${done.size}ページまで読み取りました。残りは読み取れませんでした: ${failed}` }
        : {
            tone: "info",
            text: `${pages.length}ページを読み取りました。原本と見比べて、内容が合っていれば登録してください。`,
          },
    );
    setIsReading(false);
  }

  if (loadError) {
    return <Notice tone="error">{loadError}</Notice>;
  }

  if (!data) {
    return <p className="text-sm text-muted-foreground">読み込んでいます…</p>;
  }

  return (
    <section className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">返品を登録</CardTitle>
          <CardDescription>
            問屋から届いた返品伝票を読み取るか、手入力で登録します。登録した返品は、伝票の日付の月の請求書・発注書から差し引かれます。
            数量は返品された数を正の数で入れてください。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {data.wholesalers.length === 0 ? (
            <Notice tone="warn">
              返品元の問屋がまだ登録されていません。先に「請求・発注」の設定で、問屋の宛先を追加してください。
            </Notice>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <Field className="w-[260px]">
                <FieldLabel>返品元の問屋</FieldLabel>
                <select
                  className={selectClassName}
                  value={partnerId}
                  onChange={(event) => setPartnerId(event.target.value)}
                >
                  {data.wholesalers.map((wholesaler) => (
                    <option key={wholesaler.id} value={wholesaler.id}>
                      {wholesaler.name}
                    </option>
                  ))}
                </select>
              </Field>
              <FileUploadButton
                key={fileInputKey}
                accept="application/pdf,image/jpeg,image/png"
                disabled={isReading || !partnerId}
                compact
                label={isReading ? "読み取り中…" : "返品伝票を読み取る"}
                description=""
                onFileChange={(file) => void handleFile(file)}
              />
              <Button
                variant="outline"
                disabled={!partnerId}
                onClick={() =>
                  setDrafts((current) => [
                    ...current,
                    {
                      key: nextDraftKey(),
                      source: "manual",
                      slipNo: "",
                      slipDate: "",
                      lines: [emptyLine()],
                      notes: [],
                      fileName: "",
                      storagePath: null,
                      page: null,
                    },
                  ])
                }
              >
                手入力で追加
              </Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            読み取れるのはPDF・JPEG・PNG（4MBまで）です。1ページを1枚の伝票として読み取ります。
          </p>
          {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
        </CardContent>
      </Card>

      {drafts.map((draft) => (
        <DraftCard
          key={draft.key}
          draft={draft}
          partnerId={partnerId}
          partnerName={data.wholesalers.find((wholesaler) => wholesaler.id === partnerId)?.name ?? ""}
          candidates={candidates}
          onChange={(patch) => updateDraft(draft.key, patch)}
          onDiscard={() => removeDraft(draft.key)}
          onRegistered={(message, warnings) => {
            removeDraft(draft.key);
            setReloadCount((count) => count + 1);
            setNotice(
              warnings.length > 0
                ? { tone: "warn", text: `${message} 注意: ${warnings.join(" ")}` }
                : { tone: "info", text: message },
            );
          }}
        />
      ))}

      <RegisteredReturns
        returns={data.returns}
        onDeleted={(message) => {
          setReloadCount((count) => count + 1);
          setNotice({ tone: "info", text: message });
        }}
        onError={(message) => setNotice({ tone: "error", text: message })}
      />
    </section>
  );
}

function DraftCard({
  draft,
  partnerId,
  partnerName,
  candidates,
  onChange,
  onDiscard,
  onRegistered,
}: {
  draft: Draft;
  partnerId: string;
  partnerName: string;
  candidates: Record<string, ReturnProductCandidate[]>;
  onChange: (patch: Partial<Draft>) => void;
  onDiscard: () => void;
  onRegistered: (message: string, warnings: string[]) => void;
}) {
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [originalUrl, setOriginalUrl] = useState("");
  const draftLines = useMemo(() => toDraftLines(draft.lines), [draft.lines]);
  const check = useMemo(
    () =>
      checkReturnDraft(
        { slipNo: draft.slipNo, slipDate: draft.slipDate, lines: draftLines },
        new Map(Object.entries(candidates)),
        jstToday(),
      ),
    [candidates, draft.slipDate, draft.slipNo, draftLines],
  );
  // 商品マスタをまだ引き終えていないJANがある間は、「マスタに無い」と誤って出さないよう登録を待つ。
  const isLookingUp = draftLines.some((line) => isValidJan(line.jan) && !(line.jan in candidates));
  const total = check.lines.reduce((sum, line) => sum + line.amount, 0);

  useEffect(() => {
    if (!draft.storagePath) {
      return;
    }

    let cancelled = false;
    const path = draft.storagePath;

    async function load() {
      const result = await createReturnSlipUrl(path);

      if (!cancelled && result.ok) {
        setOriginalUrl(result.data.url);
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [draft.storagePath]);

  function updateLine(index: number, patch: Partial<DraftLine>) {
    onChange({ lines: draft.lines.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line)) });
  }

  async function save() {
    setIsSaving(true);
    setSaveError("");

    const result = await registerReturn({
      billingPartnerId: partnerId,
      slipNo: draft.slipNo.trim(),
      slipDate: draft.slipDate,
      source: draft.source,
      sourceFileName: draft.fileName,
      sourceFilePath: draft.storagePath,
      sourcePage: draft.page,
      lines: draftLines,
    });

    setIsSaving(false);

    if (result.ok) {
      onRegistered(result.message ?? "返品を登録しました。", result.data.warnings);
    } else {
      setSaveError(result.message);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
          <Badge variant="secondary">{draft.source === "ocr" ? "読み取り" : "手入力"}</Badge>
          <span>
            {draft.source === "ocr" ? `${draft.fileName} ${draft.page}ページ目` : "新しい返品"}
          </span>
        </CardTitle>
        <CardDescription>
          返品元: {partnerName || "（問屋を選んでください）"}
          {isValidDateString(draft.slipDate)
            ? ` ／ ${Number(draft.slipDate.slice(0, 4))}年${Number(draft.slipDate.slice(5, 7))}月分の帳票から差し引きます`
            : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className={`grid gap-4 ${originalUrl ? "xl:grid-cols-2" : ""}`}>
        <div className="grid content-start gap-3">
          {draft.notes.map((note) => (
            <Notice key={note} tone="warn">
              {note}
            </Notice>
          ))}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel>伝票番号</FieldLabel>
              <Input value={draft.slipNo} onChange={(event) => onChange({ slipNo: event.target.value })} />
            </Field>
            <Field>
              <FieldLabel>伝票の日付</FieldLabel>
              <Input
                type="date"
                className="font-semibold"
                value={draft.slipDate}
                onChange={(event) => onChange({ slipDate: event.target.value })}
              />
            </Field>
          </div>
          <div className="overflow-x-auto">
            <Table className="min-w-[620px]">
              <TableHeader>
                <TableRow>
                  <TableHead>JAN</TableHead>
                  <TableHead>数量</TableHead>
                  <TableHead>単価</TableHead>
                  <TableHead>金額（伝票）</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {draft.lines.map((line, index) => {
                  const jan = line.jan.trim();
                  const options = candidates[jan] ?? [];
                  const product =
                    options.length === 1 ? options[0] : options.find((option) => option.clientId === line.clientId);

                  return (
                    <TableRow key={index}>
                      <TableCell className="align-top">
                        <Input
                          className="w-[150px] font-mono"
                          inputMode="numeric"
                          value={line.jan}
                          onChange={(event) => updateLine(index, { jan: event.target.value, clientId: "" })}
                        />
                        <p className="mt-1 text-xs text-muted-foreground">
                          {product
                            ? `${product.clientName}｜${product.productName}`
                            : options.length > 1
                              ? "メーカーを選んでください"
                              : ""}
                        </p>
                        {options.length > 1 ? (
                          <select
                            className={`${selectClassName} mt-1`}
                            value={line.clientId}
                            onChange={(event) => updateLine(index, { clientId: event.target.value })}
                          >
                            <option value="">選んでください</option>
                            {options.map((option) => (
                              <option key={option.clientId} value={option.clientId}>
                                {option.clientName}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </TableCell>
                      <TableCell className="align-top">
                        <Input
                          className="w-[80px]"
                          inputMode="numeric"
                          value={line.qty}
                          onChange={(event) => updateLine(index, { qty: event.target.value })}
                        />
                      </TableCell>
                      <TableCell className="align-top">
                        <Input
                          className="w-[100px]"
                          inputMode="decimal"
                          value={line.unitPrice}
                          onChange={(event) => updateLine(index, { unitPrice: event.target.value })}
                        />
                      </TableCell>
                      <TableCell className="align-top">
                        <Input
                          className="w-[120px]"
                          inputMode="numeric"
                          placeholder="空なら自動計算"
                          value={line.amount}
                          onChange={(event) => updateLine(index, { amount: event.target.value })}
                        />
                      </TableCell>
                      <TableCell className="align-top text-right">
                        {draft.lines.length > 1 ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              onChange({ lines: draft.lines.filter((_, lineIndex) => lineIndex !== index) })
                            }
                          >
                            行を削除
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <div>
            <Button variant="outline" size="sm" onClick={() => onChange({ lines: [...draft.lines, emptyLine()] })}>
              行を追加
            </Button>
          </div>
          {check.errors.map((error) => (
            <Notice key={error} tone="error">
              {error}
            </Notice>
          ))}
          {check.warnings.map((warning) => (
            <Notice key={warning} tone="warn">
              {warning}
            </Notice>
          ))}
          {check.errors.length === 0 && !isLookingUp ? (
            <Notice tone="info">
              検算が合いました。返品の金額は合計 {formatYen(total)} です。原本と見比べてから登録してください。
            </Notice>
          ) : null}
          {saveError ? <Notice tone="error">{saveError}</Notice> : null}
          <div className="flex gap-2">
            <Button
              onClick={() => void save()}
              disabled={isSaving || isLookingUp || check.errors.length > 0 || !partnerId}
            >
              {isSaving ? "登録中…" : "この内容で登録"}
            </Button>
            <Button variant="outline" onClick={onDiscard} disabled={isSaving}>
              取り消す
            </Button>
          </div>
        </div>
        {originalUrl ? (
          <iframe
            title="返品伝票の原本"
            src={`${originalUrl}#page=${draft.page ?? 1}`}
            className="h-[520px] w-full rounded-lg border"
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

function RegisteredReturns({
  returns,
  onDeleted,
  onError,
}: {
  returns: RegisteredReturn[];
  onDeleted: (message: string) => void;
  onError: (message: string) => void;
}) {
  async function openOriginal(entry: RegisteredReturn) {
    if (!entry.sourceFilePath) {
      return;
    }

    const result = await createReturnSlipUrl(entry.sourceFilePath);

    if (result.ok) {
      window.open(`${result.data.url}#page=${entry.sourcePage ?? 1}`, "_blank", "noopener");
    } else {
      onError(result.message);
    }
  }

  async function remove(entry: RegisteredReturn) {
    if (!window.confirm(`伝票番号「${entry.slipNo}」の返品を削除しますか？`)) {
      return;
    }

    const result = await deleteReturn(entry.id);

    if (result.ok) {
      onDeleted(result.message ?? "返品を削除しました。");
    } else {
      onError(result.message);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">登録済みの返品</CardTitle>
        <CardDescription>伝票の日付が新しい順に、直近200件を表示します。</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table className="min-w-[900px]">
          <TableHeader>
            <TableRow>
              <TableHead>伝票の日付</TableHead>
              <TableHead>問屋</TableHead>
              <TableHead>伝票番号</TableHead>
              <TableHead>メーカー｜商品</TableHead>
              <TableHead className="text-right">数量</TableHead>
              <TableHead className="text-right">金額</TableHead>
              <TableHead>登録者</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {returns.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-muted-foreground">
                  登録済みの返品はありません。
                </TableCell>
              </TableRow>
            ) : (
              returns.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell>{entry.slipDate}</TableCell>
                  <TableCell>{entry.partnerName}</TableCell>
                  <TableCell className="font-mono text-xs">{entry.slipNo}</TableCell>
                  <TableCell>
                    {entry.lines.map((line) => (
                      <div key={line.lineNo}>
                        {line.clientName}｜{line.productName}
                      </div>
                    ))}
                  </TableCell>
                  <TableCell className="text-right">
                    {entry.lines.map((line) => (
                      <div key={line.lineNo}>{line.qty.toLocaleString("ja-JP")}</div>
                    ))}
                  </TableCell>
                  <TableCell className="text-right">{formatYen(entry.totalAmount)}</TableCell>
                  <TableCell>{entry.registeredByName}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      {entry.sourceFilePath ? (
                        <Button variant="outline" size="sm" onClick={() => void openOriginal(entry)}>
                          原本
                        </Button>
                      ) : null}
                      <Button variant="destructive" size="sm" onClick={() => void remove(entry)}>
                        削除
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function Notice({ tone, children }: { tone: "error" | "warn" | "info"; children: React.ReactNode }) {
  const className =
    tone === "error"
      ? "border-red-200 bg-red-50 text-red-900"
      : tone === "warn"
        ? "border-amber-200 bg-amber-50 text-amber-900"
        : "border-sky-200 bg-sky-50 text-sky-900";

  return <p className={`whitespace-pre-line rounded-md border px-3 py-2 text-sm ${className}`}>{children}</p>;
}
