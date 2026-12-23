"use client";

import { useState } from "react";
import { BarChart3, Table2 } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { timeFull, timeTick } from "@/lib/format";
import { nearestIndex } from "@/lib/series";
import { cn } from "@/lib/utils";

export type Series = {
  key: string;
  label: string;
  /** CSS color, normally a --chart-N token */
  color: string;
};

export type TimePoint = { t: number } & Record<string, number | undefined>;

type Props = {
  title: string;
  description?: React.ReactNode;
  data: TimePoint[];
  series: Series[];
  /** Formats values on the axis, in the tooltip and in the table. */
  format: (v: number) => string;
  /** Values are bytes: round axis ticks to binary units. */
  binary?: boolean;
  /** x domain in unix seconds; defaults to the data extent */
  domain?: [number, number];
  /** Synchronize hover with time-series charts in the same group. */
  syncId?: string;
  showSeconds?: boolean;
  /** Fixed y maximum (e.g. 100 for percentages) */
  yMax?: number;
  /** Dashed horizontal reference, e.g. the memory or disk limit */
  reference?: { value: number; label: string };
  /** Step interpolation for counts (a gauge holds its value until the next sample). */
  step?: boolean;
  /** Previous data shown while new data loads: dimmed instead of replaced by a skeleton. */
  stale?: boolean;
  emptyText?: string;
};

// Time-series card: a 2px line with a light fill, crosshair tooltip, recessive grid, and a table view of the same data.
// One series needs no legend (the title names it); several get a legend row with swatches.
// Top of the y-axis: the smallest "round" value of 4 equal steps that covers v, so ticks land on round values.
// Binary mode rounds in KiB / MiB / GiB units so byte ticks read as e.g. 150 MiB rather than 143.1 MiB.
function niceCeil(v: number, binary = false): number {
  if (!(v > 0)) return 1;
  const unit = binary ? 1024 ** Math.max(0, Math.floor(Math.log(v) / Math.log(1024))) : 1;
  const raw = v / unit / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const steps = binary ? [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] : [1, 2, 2.5, 5, 10];
  const step = steps.map((m) => m * mag).find((x) => x >= raw * (1 - 1e-9)) ?? 10 * mag;
  return step * 4 * unit;
}

// Synced charts can have different sample intervals, so hover follows the closest time rather than an equal one.
const syncNearest = (ticks: ReadonlyArray<{ value?: unknown }>, { activeLabel }: { activeLabel?: unknown }) =>
  nearestIndex(ticks.map((t) => Number(t.value)), activeLabel == null ? NaN : Number(activeLabel));

export function TimeSeriesChart({
  title,
  description,
  data,
  series,
  format,
  binary,
  domain,
  syncId,
  showSeconds,
  yMax,
  reference,
  step,
  stale,
  emptyText = "No samples in this range",
}: Props) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const config = Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }])) satisfies ChartConfig;
  const xDomain = domain ?? (data.length ? [data[0].t, data[data.length - 1].t] : [0, 1]);
  const span = xDomain[1] - xDomain[0];
  const dataMax = data.reduce((max, p) => Math.max(max, ...series.map((s) => p[s.key] ?? 0)), 0);
  // A missing value is a gap (no sample in that bucket), never a zero.
  const formatPoint = (value: number | undefined) => (value == null ? "—" : format(value));
  // An all-zero byte series would get 1 B as top and fractional byte ticks; 4 B keeps whole-byte ticks.
  const yTop = yMax ?? Math.max(binary ? 4 : 0, niceCeil(Math.max(reference?.value ?? 0, dataMax) * 1.05, binary));
  const yTicks = [0, 1, 2, 3, 4].map((i) => (yTop * i) / 4);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        <CardAction>
          <div className="flex rounded-md border p-0.5" role="group" aria-label={`${title} view`}>
            <Button
              variant={view === "chart" ? "secondary" : "ghost"}
              size="icon-xs"
              aria-pressed={view === "chart"}
              aria-label="Chart view"
              title="Chart view"
              onClick={() => setView("chart")}
            >
              <BarChart3 />
            </Button>
            <Button
              variant={view === "table" ? "secondary" : "ghost"}
              size="icon-xs"
              aria-pressed={view === "table"}
              aria-label="Table view"
              title="Table view"
              onClick={() => setView("table")}
            >
              <Table2 />
            </Button>
          </div>
        </CardAction>
      </CardHeader>
      <CardContent className={cn("transition-opacity", stale && "opacity-50")}>
        {series.length > 1 && (
          <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {series.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <span className="h-0.5 w-3 rounded-full" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
            {reference && (
              <span className="flex items-center gap-1.5">
                <span className="w-3 border-t border-dashed border-muted-foreground" />
                {reference.label}
              </span>
            )}
          </div>
        )}
        {data.length === 0 ? (
          <div className="flex h-56 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
            {emptyText}
          </div>
        ) : view === "chart" ? (
          <ChartContainer config={config} className="aspect-auto h-56 w-full">
            <AreaChart data={data} syncId={syncId} syncMethod={syncNearest} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={xDomain}
                tickFormatter={(t: number) => timeTick(t, span, showSeconds)}
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={40}
              />
              <YAxis
                domain={[0, yTop]}
                tickFormatter={(v: number) => format(v)}
                tickLine={false}
                axisLine={false}
                width={80}
                ticks={yTicks}
              />
              <ChartTooltip
                cursor={{ strokeWidth: 1 }}
                isAnimationActive={false}
                filterNull={!syncId}
                content={({ active, payload }) => {
                  const point = payload?.[0]?.payload as TimePoint | undefined;
                  if (!active || !point) return null;
                  return (
                    <div className="grid min-w-36 gap-1.5 rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-xl">
                      <div className="font-medium">{timeFull(point.t)}</div>
                      {series.map((s) => (
                        <div key={s.key} className="flex items-center gap-2">
                          <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: s.color }} />
                          <span className="flex-1 text-muted-foreground">{s.label}</span>
                          <span className="font-mono font-medium tabular-nums">{formatPoint(point[s.key])}</span>
                        </div>
                      ))}
                      {reference && (
                        <div className="flex items-center gap-2 text-muted-foreground">
                          <span className="w-2.5 shrink-0 border-t border-dashed border-muted-foreground" />
                          <span className="flex-1">{reference.label}</span>
                          <span className="font-mono tabular-nums">{format(reference.value)}</span>
                        </div>
                      )}
                    </div>
                  );
                }}
              />
              {reference && (
                <ReferenceLine y={reference.value} stroke="var(--muted-foreground)" strokeDasharray="4 4" strokeWidth={1} />
              )}
              {series.map((s) => (
                <Area
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  type={step ? "stepAfter" : "linear"}
                  stroke={s.color}
                  strokeWidth={2}
                  fill={s.color}
                  fillOpacity={series.length > 1 ? 0.06 : 0.12}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--card)" }}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          </ChartContainer>
        ) : (
          <div className="max-h-56 overflow-auto rounded-lg border">
            <Table>
              <TableHeader className="sticky top-0 bg-card">
                <TableRow>
                  <TableHead>Time</TableHead>
                  {series.map((s) => (
                    <TableHead key={s.key} className="text-right">
                      {s.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...data].reverse().map((p) => (
                  <TableRow key={p.t}>
                    <TableCell className="text-xs tabular-nums">{timeFull(p.t)}</TableCell>
                    {series.map((s) => (
                      <TableCell key={s.key} className="text-right font-mono text-xs tabular-nums">
                        {formatPoint(p[s.key])}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
