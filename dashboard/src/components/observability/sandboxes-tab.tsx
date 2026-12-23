"use client";

import Link from "next/link";
import { Boxes, Cpu, HardDrive, MemoryStick } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { TimeSeriesChart } from "@/components/time-series-chart";
import { UsageBar } from "@/components/usage-bar";
import { bytes, num, relative, timeFull } from "@/lib/format";
import type { ObsOptions, ObsSandboxes } from "@/lib/types";
import type { Filters } from "./filters";
import { slot } from "./obs-charts";
import { useObs } from "./obs-ui";
import { compact, pct } from "./obs-units";

const P = "e2b.sandbox.";
const KNOWN = ["cpu.used", "cpu.total", "ram.used", "ram.cache", "ram.total", "disk.used", "disk.total"].map((m) => P + m);

// In-guest resource gauges of every sandbox (table sandbox_metrics_gauge, sampled by envd and shipped by the
// orchestrator). Per bucket each sandbox is averaged first, then combined across sandboxes: avg / max for
// percentages, sum for capacities (vCPUs, bytes).
export function SandboxesTab({ f, opts }: { f: Filters; opts?: ObsOptions }) {
  const q = useObs<ObsSandboxes>("sandboxes", { range: f.range, template: f.template, sandbox: f.sandbox });
  const d = q.data;
  const s = d?.series ?? [];
  const domain = d && ([d.start, d.end] as [number, number]);
  const has = (m: string) => d?.metrics.includes(P + m);
  const peak = (key: string) => Math.max(0, ...s.map((p) => p[key] ?? 0));
  const others = (d?.metrics ?? []).filter((m) => !KNOWN.includes(m));
  const tpl = new Map((opts?.templates ?? []).map((t) => [t.key, t.label ?? t.key]));
  const scoped = f.sandbox ? "this sandbox" : "all sandboxes";

  return (
    <QueryState error={q.error} data={q.data} loading={q.first}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Sandboxes sampled" icon={Boxes} value={d && num(d.sandboxCount)} hint="With at least one metric sample in range" />
        <StatCard label="Peak CPU (single sandbox)" icon={Cpu} value={d && pct(peak(`${P}cpu.used|max`))} hint="Highest bucket average of one sandbox" />
        <StatCard label="Peak memory in use" icon={MemoryStick} value={d && bytes(peak(`${P}ram.used|sum`))} hint={`Sum over ${scoped}`} />
        <StatCard label="Peak disk in use" icon={HardDrive} value={d && bytes(peak(`${P}disk.used|sum`))} hint={`Sum over ${scoped}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <TimeSeriesChart
          title="CPU usage"
          description="e2b.sandbox.cpu.used — average and busiest sandbox, % of the sandbox's vCPUs"
          data={s}
          series={[
            { key: `${P}cpu.used|avg`, label: "Average", color: slot(0) },
            { key: `${P}cpu.used|max`, label: "Busiest sandbox", color: slot(1) },
          ]}
          format={pct}
          domain={domain}
          yMax={100}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="vCPUs in use"
          description="e2b.sandbox.cpu.total — vCPUs of the sampled sandboxes, summed"
          data={s}
          series={[{ key: `${P}cpu.total|sum`, label: "vCPUs", color: slot(0) }]}
          format={(v) => num(v, 1)}
          domain={domain}
          step
          stale={q.stale}
        />
        <TimeSeriesChart
          title="Memory"
          description="e2b.sandbox.ram.* — used, page cache and total guest memory, summed"
          data={s}
          series={[
            { key: `${P}ram.used|sum`, label: "Used", color: slot(0) },
            ...(has("ram.cache") ? [{ key: `${P}ram.cache|sum`, label: "Cache", color: slot(2) }] : []),
            { key: `${P}ram.total|sum`, label: "Total", color: slot(1) },
          ]}
          format={bytes}
          binary
          domain={domain}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="Disk"
          description="e2b.sandbox.disk.* — used and total root filesystem size, summed"
          data={s}
          series={[
            { key: `${P}disk.used|sum`, label: "Used", color: slot(0) },
            { key: `${P}disk.total|sum`, label: "Total", color: slot(1) },
          ]}
          format={bytes}
          binary
          domain={domain}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="Memory per sandbox"
          description="e2b.sandbox.ram.used — average and largest sandbox"
          data={s}
          series={[
            { key: `${P}ram.used|avg`, label: "Average", color: slot(0) },
            { key: `${P}ram.used|max`, label: "Largest sandbox", color: slot(1) },
          ]}
          format={bytes}
          binary
          domain={domain}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="Disk per sandbox"
          description="e2b.sandbox.disk.used — average and largest sandbox"
          data={s}
          series={[
            { key: `${P}disk.used|avg`, label: "Average", color: slot(0) },
            { key: `${P}disk.used|max`, label: "Largest sandbox", color: slot(1) },
          ]}
          format={bytes}
          binary
          domain={domain}
          stale={q.stale}
        />
        {/* Remaining gauges (CPU hot-plug targets, pending writes, …): one chart each, average and maximum. */}
        {others.map((m) => (
          <TimeSeriesChart
            key={m}
            title={m.slice(P.length)}
            description={`${m} — average and maximum across sandboxes`}
            data={s}
            series={[
              { key: `${m}|avg`, label: "Average", color: slot(0) },
              { key: `${m}|max`, label: "Maximum", color: slot(1) },
            ]}
            format={compact}
            domain={domain}
            step
            stale={q.stale}
          />
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Sandboxes</CardTitle>
          <CardDescription>Per-sandbox aggregates over the range, most recently sampled first (up to 100)</CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState empty={!d?.top.length} emptyText="No sandbox samples in this range">
            <div className="max-h-[28rem] overflow-auto">
              <Table>
                <TableHeader className="sticky top-0 bg-card">
                  <TableRow>
                    <TableHead>Sandbox ID</TableHead>
                    <TableHead>Template</TableHead>
                    <TableHead className="text-right">Avg CPU</TableHead>
                    <TableHead>Peak CPU</TableHead>
                    <TableHead>Peak memory</TableHead>
                    <TableHead>Peak disk</TableHead>
                    <TableHead className="text-right">Samples</TableHead>
                    <TableHead>Last sample</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d?.top.map((r) => (
                    <TableRow key={r.sandboxID}>
                      <TableCell className="font-mono text-xs">
                        <Link href={`/sandboxes/${encodeURIComponent(r.sandboxID)}`} className="underline-offset-4 hover:underline">
                          {r.sandboxID}
                        </Link>
                      </TableCell>
                      <TableCell className="text-xs">{tpl.get(r.templateID) ?? (r.templateID || "—")}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{pct(r.cpuAvg)}</TableCell>
                      <TableCell>
                        <UsageBar used={r.cpuMax} total={100} label={`${pct(r.cpuMax)} of ${num(r.cpuCount)} vCPU`} />
                      </TableCell>
                      <TableCell>
                        <UsageBar used={r.ramMax} total={r.ramTotal} label={`${bytes(r.ramMax)} / ${bytes(r.ramTotal)}`} />
                      </TableCell>
                      <TableCell>
                        <UsageBar used={r.diskMax} total={r.diskTotal} label={`${bytes(r.diskMax)} / ${bytes(r.diskTotal)}`} />
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{num(r.samples)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground" title={timeFull(r.lastSeen)}>
                        {relative(new Date(r.lastSeen * 1000).toISOString())}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </QueryState>
        </CardContent>
      </Card>
    </QueryState>
  );
}
