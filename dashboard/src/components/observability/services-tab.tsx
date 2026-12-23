"use client";

import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Line, LineChart, XAxis, YAxis } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { QueryState } from "@/components/query-state";
import { TimeSeriesChart } from "@/components/time-series-chart";
import { num, timeFull } from "@/lib/format";
import type { ObsServices, OtelBreakdown, OtelMetric } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { Filters } from "./filters";
import { groupColor, type Legend, slot, TooltipBox } from "./obs-charts";
import { FilterSelect, KeyValue, useObs } from "./obs-ui";
import { compact, isByteUnit, unitFormat, unitName } from "./obs-units";

// Every OpenTelemetry metric the E2B services export (database otel), grouped by name prefix. Each card plots the
// aggregate across series: counters as a per-second rate, histograms as p50 / p95 / p99, gauges and up-down counters
// as the sum over series. Selecting a card opens a breakdown by any attribute of the metric.

const KINDS = [
  { value: "gauge", label: "Gauges" },
  { value: "counter", label: "Counters" },
  { value: "updown", label: "Up-down counters" },
  { value: "histogram", label: "Histograms" },
];

const kindOf = (m: OtelMetric) => (m.kind === "histogram" ? "histogram" : m.kind === "gauge" ? "gauge" : m.monotonic ? "counter" : "updown");
const KIND_LABEL: Record<string, string> = { gauge: "Gauge", counter: "Counter", updown: "Up-down", histogram: "Histogram" };

/** Series plotted for a metric in the overview card. */
function cardSeries(m: OtelMetric): Legend {
  if (m.kind === "histogram")
    return [
      { key: "p50", label: "p50", color: slot(0) },
      { key: "p95", label: "p95", color: slot(1) },
      { key: "p99", label: "p99", color: slot(2) },
    ];
  if (m.kind === "sum" && m.monotonic) return [{ key: "rate", label: "Rate", color: slot(0) }];
  return [{ key: "sum", label: "Sum", color: slot(0) }];
}

const formatFor = (m: { kind: string; unit: string; monotonic?: boolean }, stat?: string) =>
  m.kind === "histogram" && stat === "rate"
    ? (v: number) => `${compact(v)}/s`
    : unitFormat(m.unit, m.kind === "sum" && !!m.monotonic);

/** Group by the first name segment; groups with many metrics split by the second segment (orchestrator.block…). */
function groupMetrics(metrics: OtelMetric[]): [string, OtelMetric[]][] {
  const first = new Map<string, OtelMetric[]>();
  for (const m of metrics) {
    const k = m.name.split(".")[0];
    first.set(k, [...(first.get(k) ?? []), m]);
  }
  const out = new Map<string, OtelMetric[]>();
  for (const [k, ms] of first) {
    if (ms.length <= 12) {
      out.set(k, ms);
      continue;
    }
    // Subgroups with fewer than 3 metrics stay in the parent group, so the page does not fill with one-card rows.
    const sub = new Map<string, OtelMetric[]>();
    for (const m of ms) {
      const parts = m.name.split(".");
      const g = parts.length > 2 ? `${parts[0]}.${parts[1]}` : k;
      sub.set(g, [...(sub.get(g) ?? []), m]);
    }
    for (const [g, gm] of sub) {
      const key = gm.length >= 3 ? g : k;
      out.set(key, [...(out.get(key) ?? []), ...gm]);
    }
  }
  return [...out.entries()]
    .map(([g, gm]) => [g, gm.sort((a, b) => a.name.localeCompare(b.name))] as [string, OtelMetric[]])
    .sort((a, b) => a[0].localeCompare(b[0]));
}

function Sparkline({ m, domain }: { m: OtelMetric; domain: [number, number] }) {
  const series = cardSeries(m);
  const format = formatFor(m);
  const config = Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }])) satisfies ChartConfig;
  return (
    <ChartContainer config={config} className="aspect-auto h-16 w-full">
      <LineChart data={m.points} margin={{ top: 4, right: 2, left: 2, bottom: 2 }}>
        <XAxis dataKey="t" type="number" domain={domain} hide />
        <YAxis hide domain={[0, "auto"]} />
        <ChartTooltip
          isAnimationActive={false}
          cursor={{ stroke: "var(--border)" }}
          allowEscapeViewBox={{ x: false, y: true }}
          content={({ active, payload }) => {
            const p = payload?.[0]?.payload as Record<string, number> | undefined;
            if (!active || !p) return null;
            return (
              <TooltipBox
                title={timeFull(p.t)}
                rows={series.map((s) => ({ label: s.label, color: series.length > 1 ? s.color : undefined, value: p[s.key] === undefined ? "—" : format(p[s.key]) }))}
              />
            );
          }}
        />
        {series.map((s) => (
          <Line
            key={s.key}
            dataKey={s.key}
            stroke={s.color}
            strokeWidth={2}
            dot={m.points.length < 3 ? { r: 2.5, fill: s.color, strokeWidth: 0 } : false}
            isAnimationActive={false}
            connectNulls
            type={m.kind === "gauge" || (m.kind === "sum" && !m.monotonic) ? "stepAfter" : "monotone"}
          />
        ))}
      </LineChart>
    </ChartContainer>
  );
}

function MetricCard({ m, domain, onOpen }: { m: OtelMetric; domain: [number, number]; onOpen: () => void }) {
  const series = cardSeries(m);
  const format = formatFor(m);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card p-3 text-left transition-colors hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      aria-label={`${m.name} details`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="min-w-0 font-mono text-xs font-medium break-all" title={m.description || m.name}>
          {m.name}
        </span>
        <Badge variant="outline" className="shrink-0 text-[10px] font-normal">
          {KIND_LABEL[kindOf(m)]}
        </Badge>
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-lg font-semibold tabular-nums">{m.last === null ? "—" : format(m.last)}</span>
        <span className="truncate text-[11px] text-muted-foreground">
          {m.kind === "histogram" ? "p95, latest" : m.kind === "sum" && m.monotonic ? "rate, latest" : "sum, latest"}
        </span>
      </div>
      {m.points.length ? (
        <Sparkline m={m} domain={domain} />
      ) : (
        <div className="flex h-16 items-center justify-center text-xs text-muted-foreground">No points in range</div>
      )}
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="truncate">{m.services.join(", ") || "—"}</span>
        {series.length > 1 && (
          <span className="flex shrink-0 gap-2">
            {series.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-1">
                <span className="h-0.5 w-2.5 rounded" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </span>
        )}
      </div>
    </button>
  );
}

/** "attr:k.v" → ["attr", "k.v"] (split at the first colon only). */
const splitKey = (k: string): [string, string] => {
  const i = k.indexOf(":");
  return i < 0 ? [k, ""] : [k.slice(0, i), k.slice(i + 1)];
};

const keyLabel = (k: string) => {
  const [kind, name] = splitKey(k);
  return kind === "resource" ? `${name} (resource)` : name;
};

function statOptions(m: OtelMetric) {
  if (m.kind === "histogram")
    return [
      { value: "p50", label: "p50" },
      { value: "p95", label: "p95" },
      { value: "p99", label: "p99" },
      { value: "avg", label: "Average" },
      { value: "rate", label: "Observations/s" },
    ];
  if (m.kind === "sum" && m.monotonic) return [];
  return [
    { value: "sum", label: "Sum" },
    { value: "avg", label: "Average" },
    { value: "max", label: "Max" },
  ];
}

function MetricSheet({ m, f, onClose }: { m: OtelMetric | null; f: Filters; onClose: () => void }) {
  const [by, setBy] = useState("");
  const [stat, setStat] = useState("");
  const stats = m ? statOptions(m) : [];
  const st = stats.some((s) => s.value === stat) ? stat : (stats[m?.kind === "histogram" ? 1 : 0]?.value ?? "");
  const q = useObs<OtelBreakdown>(
    "breakdown",
    m ? { range: f.range, service: f.service, host: f.host, metric: m.name, by, stat: st } : null,
  );
  const d = q.data && m && q.data.name === m.name ? q.data : undefined;
  const series = (d?.groups ?? []).map((g, i) => ({ key: g, label: g, color: groupColor(g, i) }));
  const format = m ? formatFor(m, st) : (v: number) => num(v);

  return (
    <Sheet
      open={!!m}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
          setBy("");
          setStat("");
        }
      }}
    >
      <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-3xl">
        {m && (
          <>
            <SheetHeader>
              <SheetTitle className="font-mono text-base break-all">{m.name}</SheetTitle>
              <SheetDescription>{m.description || "No description"}</SheetDescription>
            </SheetHeader>
            <div className="space-y-4 px-4 pb-6">
              <div className="flex flex-wrap gap-2">
                <FilterSelect
                  label="Group by"
                  value={d?.by ?? by}
                  onChange={setBy}
                  allLabel="Default"
                  options={(d?.keys ?? []).map((k) => ({ value: k, label: keyLabel(k) }))}
                />
                {stats.length > 0 && (
                  <FilterSelect label="Statistic" value={st} onChange={setStat} allLabel="Default" options={stats} />
                )}
              </div>
              <QueryState error={q.error} data={q.data} loading={!d && !q.error}>
                <TimeSeriesChart
                  title={d ? `By ${keyLabel(d.by)}` : "Breakdown"}
                  description={
                    m.kind === "histogram"
                      ? `${stats.find((s) => s.value === st)?.label} per group (top 7, the rest as Other)`
                      : m.kind === "sum" && m.monotonic
                        ? "Per-second rate per group (top 7, the rest as Other)"
                        : `${stats.find((s) => s.value === st)?.label} over series per group (top 7, the rest as Other)`
                  }
                  data={d?.series ?? []}
                  series={series}
                  format={format}
                  binary={isByteUnit(m.unit) && st !== "rate"}
                  domain={d && [d.start, d.end]}
                  stale={q.isLoading}
                  emptyText="No points in this range"
                />
              </QueryState>
              <Card>
                <CardHeader>
                  <CardTitle>Metric</CardTitle>
                  <CardDescription>As reported by the OpenTelemetry SDK of the services</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  <KeyValue label="Kind">{KIND_LABEL[kindOf(m)]}</KeyValue>
                  <KeyValue label="Unit">{unitName(m.unit) || "—"}</KeyValue>
                  <KeyValue label="Services">{m.services.join(", ") || "—"}</KeyValue>
                  <KeyValue label="Series in range">{num(m.seriesCount)}</KeyValue>
                  <KeyValue label="Attributes">{d ? d.keys.map(keyLabel).join(", ") || "—" : "…"}</KeyValue>
                </CardContent>
              </Card>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function ServicesTab({ f }: { f: Filters }) {
  const q = useObs<ObsServices>("services", { range: f.range, service: f.service, host: f.host });
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [open, setOpen] = useState<OtelMetric | null>(null);
  const d = q.data;
  const domain: [number, number] = d ? [d.start, d.end] : [0, 1];

  const metrics = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (d?.metrics ?? []).filter(
      (m) => (!kind || kindOf(m) === kind) && (!s || m.name.toLowerCase().includes(s) || m.description.toLowerCase().includes(s)),
    );
  }, [d, search, kind]);
  const groups = useMemo(() => groupMetrics(metrics), [metrics]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const m of d?.metrics ?? []) c[kindOf(m)] = (c[kindOf(m)] ?? 0) + 1;
    return c;
  }, [d]);

  return (
    <QueryState error={q.error} data={q.data} loading={q.first}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search metrics"
            aria-label="Search metrics"
            className="h-8 w-64 pl-8"
          />
        </div>
        <FilterSelect
          label="Kind"
          value={kind}
          onChange={setKind}
          allLabel="All"
          options={KINDS.map((k) => ({ ...k, hint: String(counts[k.value] ?? 0) }))}
        />
        <span className="text-xs text-muted-foreground">
          {num(metrics.length)} of {num(d?.metrics.length ?? 0)} metrics · {groups.length} groups
        </span>
        {groups.length > 1 && (
          <nav className="flex w-full flex-wrap gap-1.5" aria-label="Metric groups">
            {groups.map(([g, ms]) => (
              <a key={g} href={`#metrics-${g}`} className="rounded-md border px-2 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground">
                {g} <span className="tabular-nums">{ms.length}</span>
              </a>
            ))}
          </nav>
        )}
      </div>

      <QueryState
        empty={!metrics.length}
        emptyText={d?.metrics.length ? "No metrics match the filters" : "No service metrics in this range (is the OTel collector writing to ClickHouse?)"}
      >
        <div className={cn("space-y-6 transition-opacity", q.stale && "opacity-50")}>
          {groups.map(([g, ms]) => (
            <section key={g} id={`metrics-${g}`} className="scroll-mt-20 space-y-2">
              <h3 className="flex items-baseline gap-2 text-sm font-semibold">
                <span className="font-mono">{g}</span>
                <span className="text-xs font-normal text-muted-foreground">{ms.length} metrics</span>
              </h3>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {ms.map((m) => (
                  <MetricCard key={m.name} m={m} domain={domain} onOpen={() => setOpen(m)} />
                ))}
              </div>
            </section>
          ))}
        </div>
      </QueryState>

      <MetricSheet m={open} f={f} onClose={() => setOpen(null)} />
    </QueryState>
  );
}
