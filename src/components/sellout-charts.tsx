"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SelloutChartRow, SelloutMonthlyChartRow } from "@/lib/sellout-view";

function formatYen(amount: number) {
  return `¥${amount.toLocaleString("ja-JP")}`;
}

function formatChartMonthLabel(value: string) {
  const [year, month] = value.split("-");
  if (!year || !month) {
    return value;
  }

  return `${year.slice(2)}年${Number(month)}月`;
}

function formatChartAmount(value: number) {
  if (value >= 10000) {
    return `${Math.round(value / 1000) / 10}万`;
  }

  return value.toLocaleString("ja-JP");
}

/** 目盛りの上限。最大値のすぐ上の「きりのいい値」にして棒を大きく見せる */
export function getNiceChartMax(value: number) {
  if (!Number.isFinite(value) || value <= 0) {
    return 1;
  }

  const base = 10 ** Math.floor(Math.log10(value));
  const steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const step = steps.find((candidate) => candidate * base >= value) ?? 10;

  return step * base;
}

/** 小売企業の色。参照パレットの固定順（色覚多様性の検証済み）で、9社目以降はグレー */
const RETAILER_COLORS = [
  { fill: "#2a78d6", text: "#ffffff" },
  { fill: "#eb6834", text: "#ffffff" },
  { fill: "#1baf7a", text: "#0b0b0b" },
  { fill: "#eda100", text: "#0b0b0b" },
  { fill: "#e87ba4", text: "#0b0b0b" },
  { fill: "#008300", text: "#ffffff" },
  { fill: "#6250d6", text: "#ffffff" },
  { fill: "#e34948", text: "#ffffff" },
];
const OTHER_RETAILER_COLOR = { fill: "#8a8984", text: "#ffffff" };

function getRetailerColor(retailer: string, retailerOrder: string[]) {
  const index = retailerOrder.indexOf(retailer);
  return index >= 0 && index < RETAILER_COLORS.length ? RETAILER_COLORS[index] : OTHER_RETAILER_COLOR;
}

function formatShare(amount: number, total: number) {
  return total > 0 ? `${Math.round((amount / total) * 100)}%` : "0%";
}

/** 棒グラフの描画領域の高さ(px) */
const PLOT_HEIGHT = 240;
/** この高さ以上の区画にだけ割合を表示する(px) */
const MIN_LABEL_SEGMENT_HEIGHT = 18;

/** この本数まで幅いっぱいに伸ばし、超えたら横スクロール */
const MAX_VISIBLE_MONTHS = 12;

export function SelloutCharts({
  monthlyRows,
  productRows,
  retailerOrder,
  selectedMonthKey = "",
  onMonthSelect,
}: {
  monthlyRows: SelloutMonthlyChartRow[];
  productRows: SelloutChartRow[];
  retailerOrder: string[];
  selectedMonthKey?: string;
  onMonthSelect?: (monthKey: string) => void;
}) {
  const maxMonthlyAmount = Math.max(...monthlyRows.map((row) => row.amount), 1);
  const monthlyAmountScaleMax = getNiceChartMax(maxMonthlyAmount);
  const needsScroll = monthlyRows.length > MAX_VISIBLE_MONTHS;
  const visibleRetailers = retailerOrder.filter((retailer) =>
    monthlyRows.some((row) => (row.amountByRetailer[retailer] ?? 0) > 0),
  );

  return (
    <div className="grid gap-3 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">月別売上金額推移（小売企業別）</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          {monthlyRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">表示できるデータがありません。</p>
          ) : (
            <>
              <div className="grid grid-cols-[44px_minmax(0,1fr)] gap-2">
                <div
                  className="relative text-right text-[10px] text-muted-foreground"
                  style={{ height: `${PLOT_HEIGHT}px`, marginTop: "20px" }}
                >
                  {[1, 0.5, 0].map((ratio) => (
                    <span
                      key={ratio}
                      className="absolute right-0 -translate-y-1/2"
                      style={{ top: `${(1 - ratio) * 100}%` }}
                    >
                      {ratio === 0 ? "0" : formatChartAmount(monthlyAmountScaleMax * ratio)}
                    </span>
                  ))}
                </div>
                <div className="relative">
                  <div className={needsScroll ? "overflow-x-auto pb-2" : ""}>
                    <div className="relative flex items-end gap-2 pt-5 sm:gap-3">
                      <div
                        className="pointer-events-none absolute inset-x-0 border-t border-dashed border-border"
                        style={{ top: "20px" }}
                      />
                      <div
                        className="pointer-events-none absolute inset-x-0 border-t border-dashed border-border"
                        style={{ top: `${20 + PLOT_HEIGHT / 2}px` }}
                      />
                      {monthlyRows.map((row, rowIndex) => {
                        const tooltipSideClass =
                          rowIndex < monthlyRows.length / 2 ? "left-full ml-2" : "right-full mr-2";
                        const barHeight =
                          row.amount > 0
                            ? Math.max((row.amount / monthlyAmountScaleMax) * PLOT_HEIGHT, 4)
                            : 0;
                        const isSelected = selectedMonthKey === row.label;
                        const isSelectable = row.amount > 0 && Boolean(onMonthSelect);
                        const segments = [...retailerOrder, ...Object.keys(row.amountByRetailer)]
                          .filter((retailer, index, list) => list.indexOf(retailer) === index)
                          .map((retailer) => ({
                            retailer,
                            amount: row.amountByRetailer[retailer] ?? 0,
                            color: getRetailerColor(retailer, retailerOrder),
                          }))
                          .filter((segment) => segment.amount > 0);
                        const BarElement = isSelectable ? "button" : "div";

                        return (
                          <div
                            key={row.label}
                            className={
                              needsScroll
                                ? "flex w-16 shrink-0 flex-col items-center"
                                : "flex min-w-0 flex-1 flex-col items-center"
                            }
                          >
                            <div className="flex flex-col items-center justify-end" style={{ height: `${PLOT_HEIGHT}px` }}>
                              <span className="mb-1 whitespace-nowrap text-[10px] font-medium text-muted-foreground">
                                {formatChartAmount(row.amount)}
                              </span>
                              <BarElement
                                {...(isSelectable
                                  ? {
                                      type: "button" as const,
                                      "aria-label": `${formatChartMonthLabel(row.label)}の実績を表示`,
                                      "aria-pressed": isSelected,
                                      onClick: () => onMonthSelect?.(row.label),
                                    }
                                  : {})}
                                className={`group relative flex w-14 max-w-full flex-col-reverse gap-[2px] rounded-t-[4px] hover:z-30 ${
                                  isSelected ? "ring-2 ring-foreground/70 ring-offset-2 ring-offset-background" : ""
                                } ${isSelectable ? "cursor-pointer" : ""}`}
                                style={{ height: `${barHeight}px` }}
                              >
                                {segments.map((segment, index) => {
                                  const segmentHeight =
                                    (segment.amount / row.amount) * barHeight -
                                    (segments.length > 1 ? 2 : 0);
                                  const isTop = index === segments.length - 1;

                                  return (
                                    <div
                                      key={segment.retailer}
                                      className={`flex items-center justify-center overflow-hidden text-[10px] font-semibold transition-opacity group-hover:opacity-100 ${
                                        isTop ? "rounded-t-[4px]" : ""
                                      } ${selectedMonthKey && !isSelected ? "opacity-60" : ""}`}
                                      style={{
                                        height: `${Math.max(segmentHeight, 1)}px`,
                                        backgroundColor: segment.color.fill,
                                        color: segment.color.text,
                                      }}
                                    >
                                      {segmentHeight >= MIN_LABEL_SEGMENT_HEIGHT
                                        ? formatShare(segment.amount, row.amount)
                                        : null}
                                    </div>
                                  );
                                })}
                                <div
                                  className={`pointer-events-none absolute bottom-0 z-10 hidden whitespace-nowrap rounded border bg-popover px-3 py-2 text-left text-xs font-normal text-popover-foreground shadow-md group-hover:block ${tooltipSideClass}`}
                                >
                                  <div className="mb-1 font-semibold">
                                    {formatChartMonthLabel(row.label)}　{formatYen(row.amount)}
                                  </div>
                                  {[...segments].reverse().map((segment) => (
                                    <div key={segment.retailer} className="flex items-center gap-2">
                                      <span
                                        className="inline-block h-2.5 w-2.5 rounded-sm"
                                        style={{ backgroundColor: segment.color.fill }}
                                      />
                                      <span>{segment.retailer}</span>
                                      <span className="ml-auto pl-3 tabular-nums">
                                        {formatYen(segment.amount)}（{formatShare(segment.amount, row.amount)}）
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </BarElement>
                            </div>
                            <div
                              className={`mt-1 whitespace-nowrap border-t pt-1 text-[10px] ${
                                isSelected ? "font-semibold text-foreground" : "text-muted-foreground"
                              }`}
                            >
                              {formatChartMonthLabel(row.label)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  {needsScroll ? (
                    <div className="pointer-events-none absolute right-3 bottom-8 flex justify-end">
                      <span className="rounded-full border bg-background px-2 py-1 text-xs text-muted-foreground shadow-sm">
                        スクロールできます →
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
              {visibleRetailers.length > 0 ? (
                <div className="flex flex-wrap gap-x-4 gap-y-1 pl-[52px] text-xs text-muted-foreground">
                  {visibleRetailers.map((retailer) => (
                    <span key={retailer} className="flex items-center gap-1.5">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-sm"
                        style={{ backgroundColor: getRetailerColor(retailer, retailerOrder).fill }}
                      />
                      {retailer}
                    </span>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">商品別売上数量ランキング</CardTitle>
        </CardHeader>
        <CardContent>
          {productRows.length === 0 ? (
            <p className="text-sm text-muted-foreground">表示できるデータがありません。</p>
          ) : (
            <div className="flex flex-col gap-3">
              {productRows.map((row) => {
                const maxQty = Math.max(...productRows.map((candidate) => candidate.qty), 1);
                const width = Math.max((row.qty / maxQty) * 100, row.qty > 0 ? 6 : 1);

                return (
                  <div key={row.label} className="grid gap-1.5">
                    <div className="truncate text-xs font-medium text-foreground">{row.label}</div>
                    <div className="relative h-[18px] overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-emerald-700" style={{ width: `${width}%` }} />
                      <div className="absolute inset-y-0 left-0 flex items-center rounded-full bg-emerald-900 px-3 text-xs font-bold text-white">
                        <span className="shrink-0">
                          {row.qty.toLocaleString()}点 / {formatYen(row.amount)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
