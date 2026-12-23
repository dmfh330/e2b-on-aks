"use client";

import { useState } from "react";
import { BarChart3, Table2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { num, timeFull, timeTick } from "@/lib/format";
import type { Bucket, Count } from "@/lib/types";
import { cn } from "@/lib/utils";
import { pct } from "./obs-units";

// Chart cards of the Observability tabs. One system: fixed-order categorical slots (--chart-1..8), "Other" in
// neutral gray, thin marks, a legend for two or more series, a hover tooltip on every mark and a table view of the
// same data.

export const slot = (i: number) => `var(--chart-${(i % 8) + 1})`;
const OTHER_COLOR = "var(--muted-foreground)";
/** Color of the i-th group, with "Other" always gray. */
export const groupColor = (name: string, i: number) => (name === "Other" ? OTHER_COLOR : slot(i));

/** Share of one value in a total, as shown in tooltips and tables. */
const share = (value: number, total: number) => (total ? pct((value / total) * 100) : "—");

// ---- Card shell with a chart / table toggle ----

export type Legend = { key: string; label: string; color: string }[];

function ViewToggle({ title, view, setView }: { title: string; view: string; setView: (v: "chart" | "table") => void }) {
  return (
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
  );
}

export function ChartCard({
  title,
  description,
  legend,
  stale,
  empty,
  emptyText = "No data in this range",
  height = "h-56",
  chart,
  table,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  legend?: Legend;
  stale?: boolean;
  empty?: boolean;
  emptyText?: string;
  height?: string;
  chart: () => React.ReactNode;
  table: () => React.ReactNode;
  className?: string;
}) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        <CardAction>
          <ViewToggle title={title} view={view} setView={setView} />
        </CardAction>
      </CardHeader>
      <CardContent className={cn("transition-opacity", stale && "opacity-50")}>
        {legend && legend.length > 1 && view === "chart" && !empty && <LegendRow legend={legend} />}
        {empty ? (
          <div className={cn("flex items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground", height)}>
            {emptyText}
          </div>
        ) : view === "chart" ? (
          chart()
        ) : (
          <div className={cn("overflow-auto rounded-lg border", height === "h-56" ? "max-h-56" : "max-h-96")}>{table()}</div>
        )}
      </CardContent>
    </Card>
  );
}

export function LegendRow({ legend, shape = "bar" }: { legend: Legend; shape?: "bar" | "line" }) {
  return (
    <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {legend.map((s) => (
        <span key={s.key} className="flex items-center gap-1.5">
          <span className={shape === "line" ? "h-0.5 w-3 rounded-full" : "size-2.5 rounded-[2px]"} style={{ background: s.color }} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

export function TooltipBox({ title, rows, footer }: { title: string; rows: { label: string; color?: string; value: string }[]; footer?: React.ReactNode }) {
  return (
    <div className="grid min-w-40 max-w-80 gap-1.5 rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <div className="font-medium break-all">{title}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2">
          {r.color && <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: r.color }} />}
          <span className="flex-1 truncate text-muted-foreground">{r.label}</span>
          <span className="font-mono font-medium tabular-nums">{r.value}</span>
        </div>
      ))}
      {footer}
    </div>
  );
}

// ---- Stacked bars over time (event counts per bucket) ----

export function TimeBarChart({
  title,
  description,
  data,
  series,
  format = (v: number) => num(v),
  stale,
  emptyText,
  domain,
}: {
  title: string;
  description?: React.ReactNode;
  data: Bucket[];
  series: Legend;
  format?: (v: number) => string;
  stale?: boolean;
  emptyText?: string;
  domain?: [number, number];
}) {
  const config = Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }])) satisfies ChartConfig;
  const span = domain ? domain[1] - domain[0] : data.length ? data[data.length - 1].t - data[0].t : 0;
  const total = data.reduce((a, p) => a + series.reduce((b, s) => b + (p[s.key] ?? 0), 0), 0);
  return (
    <ChartCard
      title={title}
      description={description}
      legend={series}
      stale={stale}
      empty={total === 0}
      emptyText={emptyText}
      chart={() => (
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <BarChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }} barCategoryGap={1}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="t"
              tickFormatter={(t: number) => timeTick(t, span)}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={40}
            />
            <YAxis tickFormatter={(v: number) => format(v)} tickLine={false} axisLine={false} width={64} allowDecimals={false} />
            <ChartTooltip
              cursor={{ fill: "var(--muted)", opacity: 0.6 }}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as Bucket | undefined;
                if (!active || !p) return null;
                const sum = series.reduce((a, s) => a + (p[s.key] ?? 0), 0);
                return (
                  <TooltipBox
                    title={timeFull(p.t)}
                    rows={[
                      ...[...series].reverse().map((s) => ({ label: s.label, color: s.color, value: format(p[s.key] ?? 0) })),
                      ...(series.length > 1 ? [{ label: "Total", value: format(sum) }] : []),
                    ]}
                  />
                );
              }}
            />
            {series.map((s, i) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                stackId="a"
                fill={s.color}
                stroke="var(--card)"
                strokeWidth={series.length > 1 ? 1 : 0}
                maxBarSize={24}
                radius={i === series.length - 1 ? [2, 2, 0, 0] : 0}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ChartContainer>
      )}
      table={() => (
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
            {[...data]
              .reverse()
              .filter((p) => series.some((s) => p[s.key]))
              .map((p) => (
                <TableRow key={p.t}>
                  <TableCell className="text-xs tabular-nums">{timeFull(p.t)}</TableCell>
                  {series.map((s) => (
                    <TableCell key={s.key} className="text-right font-mono text-xs tabular-nums">
                      {format(p[s.key] ?? 0)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
          </TableBody>
        </Table>
      )}
    />
  );
}

// ---- Ranked horizontal bars (top-N categories) ----

export function RankedBars({
  title,
  description,
  data,
  format = (v: number) => num(v),
  valueLabel = "Count",
  stale,
  emptyText,
  color = slot(0),
  limit = 10,
}: {
  title: string;
  description?: React.ReactNode;
  data: Count[];
  format?: (v: number) => string;
  valueLabel?: string;
  stale?: boolean;
  emptyText?: string;
  color?: string;
  limit?: number;
}) {
  // Past the limit, the tail folds into one gray "Other" bar.
  const sorted = [...data].sort((a, b) => b.value - a.value);
  const rows: (Count & { other?: boolean })[] = sorted.slice(0, limit);
  const rest = sorted.slice(limit);
  if (rest.length) rows.push({ key: "Other", label: `Other (${rest.length})`, value: rest.reduce((a, r) => a + r.value, 0), other: true });
  const total = rows.reduce((a, r) => a + r.value, 0);
  const height = Math.max(96, rows.length * 32 + 16);
  return (
    <ChartCard
      title={title}
      description={description}
      stale={stale}
      empty={rows.length === 0}
      emptyText={emptyText}
      height={rows.length ? "" : "h-32"}
      chart={() => (
        <ChartContainer config={{ value: { label: valueLabel, color } }} className="aspect-auto w-full" style={{ height }}>
          <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 56, left: 0, bottom: 0 }} barCategoryGap={6}>
            <XAxis type="number" hide domain={[0, "dataMax"]} />
            <YAxis
              type="category"
              dataKey="key"
              tickLine={false}
              axisLine={false}
              width={150}
              tickFormatter={(k: string) => {
                const r = rows.find((x) => x.key === k);
                const l = r?.label ?? k;
                return l.length > 22 ? `${l.slice(0, 21)}…` : l;
              }}
            />
            <ChartTooltip
              cursor={{ fill: "var(--muted)", opacity: 0.6 }}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as Count | undefined;
                if (!active || !r) return null;
                return (
                  <TooltipBox
                    title={r.label && r.label !== r.key ? `${r.label} (${r.key})` : r.key}
                    rows={[
                      { label: valueLabel, value: format(r.value) },
                      { label: "Share", value: share(r.value, total) },
                    ]}
                  />
                );
              }}
            />
            <Bar
              dataKey="value"
              maxBarSize={24}
              radius={[0, 4, 4, 0]}
              isAnimationActive={false}
              label={{ position: "right", className: "fill-muted-foreground text-xs tabular-nums", formatter: (v: unknown) => format(Number(v)) }}
            >
              {rows.map((r) => (
                <Cell key={r.key} fill={r.other ? OTHER_COLOR : color} />
              ))}
            </Bar>
          </BarChart>
        </ChartContainer>
      )}
      table={() => <ShareTable nameLabel="Name" valueLabel={valueLabel} rows={sorted} total={total} format={format} />}
    />
  );
}

// ---- Histogram (ordered bins) ----

export function Histogram({
  title,
  description,
  data,
  stale,
  emptyText,
  valueLabel = "Count",
}: {
  title: string;
  description?: React.ReactNode;
  data: Count[];
  stale?: boolean;
  emptyText?: string;
  valueLabel?: string;
}) {
  const total = data.reduce((a, r) => a + r.value, 0);
  return (
    <ChartCard
      title={title}
      description={description}
      stale={stale}
      empty={total === 0}
      emptyText={emptyText}
      chart={() => (
        <ChartContainer config={{ value: { label: valueLabel, color: slot(0) } }} className="aspect-auto h-56 w-full">
          <BarChart data={data} margin={{ top: 16, right: 12, left: 0, bottom: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="key" tickLine={false} axisLine={false} tickMargin={8} interval={0} fontSize={11} />
            <YAxis tickLine={false} axisLine={false} width={48} allowDecimals={false} />
            <ChartTooltip
              cursor={{ fill: "var(--muted)", opacity: 0.6 }}
              isAnimationActive={false}
              content={({ active, payload }) => {
                const r = payload?.[0]?.payload as Count | undefined;
                if (!active || !r) return null;
                return (
                  <TooltipBox
                    title={r.key}
                    rows={[
                      { label: valueLabel, value: num(r.value) },
                      { label: "Share", value: share(r.value, total) },
                    ]}
                  />
                );
              }}
            />
            <Bar dataKey="value" fill={slot(0)} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ChartContainer>
      )}
      table={() => <ShareTable nameLabel="Bin" valueLabel={valueLabel} rows={data} total={total} format={num} />}
    />
  );
}

// ---- Name | value | share table (table view of ranked bars and histograms) ----

function ShareTable({
  nameLabel,
  valueLabel,
  rows,
  total,
  format,
}: {
  nameLabel: string;
  valueLabel: string;
  rows: Count[];
  total: number;
  format: (v: number) => string;
}) {
  return (
    <Table>
      <TableHeader className="sticky top-0 bg-card">
        <TableRow>
          <TableHead>{nameLabel}</TableHead>
          <TableHead className="text-right">{valueLabel}</TableHead>
          <TableHead className="text-right">Share</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell className="text-xs">
              {r.label ?? r.key}
              {r.label && r.label !== r.key && <span className="ml-2 font-mono text-muted-foreground">{r.key}</span>}
            </TableCell>
            <TableCell className="text-right font-mono text-xs tabular-nums">{format(r.value)}</TableCell>
            <TableCell className="text-right font-mono text-xs tabular-nums">{share(r.value, total)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
