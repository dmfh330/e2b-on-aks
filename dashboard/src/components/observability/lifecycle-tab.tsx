"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { Clock, Pause, Play, Plus, Skull } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { num, timeFull } from "@/lib/format";
import type { ObsLifecycle, ObsOptions } from "@/lib/types";
import type { Filters } from "./filters";
import { Histogram, RankedBars, slot, TimeBarChart } from "./obs-charts";
import { KeyValue, useObs } from "./obs-ui";
import { duration } from "./obs-units";

// Fixed color per event type, so a type keeps its color when filters hide others.
const TYPE_ORDER = ["created", "updated", "paused", "resumed", "killed"];
const typeLabel = (t: string) => {
  const s = t.replace(/^sandbox\.lifecycle\./, "");
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const typeColor = (t: string, all: string[]) => {
  const i = TYPE_ORDER.indexOf(t.replace(/^sandbox\.lifecycle\./, ""));
  return slot(i >= 0 ? i : TYPE_ORDER.length + all.indexOf(t));
};
const ms = (v: number) => duration(v / 1000);

function detailSummary(json: string): string {
  try {
    const d = JSON.parse(json) as Record<string, unknown> & { execution?: Record<string, unknown> };
    const parts: string[] = [];
    if (d.kill_reason) parts.push(`reason ${d.kill_reason}`);
    if (d.pause_mode) parts.push(`mode ${d.pause_mode}`);
    const e = d.execution;
    if (e?.execution_time) parts.push(`ran ${ms(Number(e.execution_time))}`);
    if (e?.vcpu_count) parts.push(`${e.vcpu_count} vCPU · ${e.memory_mb} MiB`);
    return parts.join(" · ");
  } catch {
    return "";
  }
}

// Sandbox lifecycle events (table sandbox_events): created / updated / paused / resumed / killed, with the kill
// reason, pause mode and execution summary (runtime, vCPU, memory) carried in event_data.
export function LifecycleTab({ f, opts }: { f: Filters; opts?: ObsOptions }) {
  const q = useObs<ObsLifecycle>("lifecycle", { range: f.range, template: f.template, sandbox: f.sandbox });
  const d = q.data;
  const [open, setOpen] = useState<number | null>(null);
  const tpl = new Map((opts?.templates ?? []).map((t) => [t.key, t.label ?? t.key]));
  const total = (s: string) => d?.totals[`sandbox.lifecycle.${s}`] ?? 0;
  const series = (d?.types ?? []).map((t) => ({ key: t, label: typeLabel(t), color: typeColor(t, d?.types ?? []) }));
  const e = d?.execution;

  return (
    <QueryState error={q.error} data={q.data} loading={q.first}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Created" icon={Plus} value={d && num(total("created"))} />
        <StatCard label="Killed" icon={Skull} value={d && num(total("killed"))} />
        <StatCard label="Paused" icon={Pause} value={d && num(total("paused"))} />
        <StatCard label="Resumed" icon={Play} value={d && num(total("resumed"))} />
        <StatCard
          label="Median runtime"
          icon={Clock}
          value={e && (e.count ? ms(e.p50) : "—")}
          hint={e && e.count ? `p95 ${ms(e.p95)} · max ${ms(e.max)}` : "No ended sandboxes in range"}
        />
      </div>

      <TimeBarChart
        title="Lifecycle events"
        description="Events per bucket, stacked by type"
        data={d?.series ?? []}
        series={series}
        domain={d && [d.start, d.end]}
        stale={q.stale}
        emptyText="No lifecycle events in this range"
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Histogram
          title="Runtime distribution"
          description="execution_time of killed and paused sandboxes (time since start or last resume)"
          data={d?.executionHistogram ?? []}
          valueLabel="Sandboxes"
          stale={q.stale}
          emptyText="No ended sandboxes in this range"
        />
        <Card>
          <CardHeader>
            <CardTitle>Runtime statistics</CardTitle>
            <CardDescription>Over {e ? num(e.count) : "—"} killed or paused sandboxes</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <KeyValue label="Average">{e?.count ? ms(e.avg) : "—"}</KeyValue>
            <KeyValue label="Median (p50)">{e?.count ? ms(e.p50) : "—"}</KeyValue>
            <KeyValue label="p95">{e?.count ? ms(e.p95) : "—"}</KeyValue>
            <KeyValue label="Longest">{e?.count ? ms(e.max) : "—"}</KeyValue>
            <div className="pt-2 text-xs font-medium text-muted-foreground">Events by type</div>
            {series.map((s) => (
              <KeyValue key={s.key} label={s.label}>
                {num(d?.totals[s.key])}
              </KeyValue>
            ))}
          </CardContent>
        </Card>
        <RankedBars
          title="Kill reasons"
          description="kill_reason of sandbox.lifecycle.killed"
          data={d?.killReasons ?? []}
          valueLabel="Sandboxes"
          stale={q.stale}
          emptyText="No killed sandboxes"
        />
        <RankedBars
          title="Pause modes"
          description="pause_mode of sandbox.lifecycle.paused"
          data={d?.pauseModes ?? []}
          valueLabel="Pauses"
          color={slot(2)}
          stale={q.stale}
          emptyText="No paused sandboxes"
        />
        <RankedBars
          title="Sandboxes created by template"
          data={d?.byTemplate ?? []}
          valueLabel="Created"
          stale={q.stale}
          emptyText="No sandboxes created"
        />
        <RankedBars
          title="Sandbox sizes"
          description="vCPU and memory of ended sandboxes"
          data={d?.shapes ?? []}
          valueLabel="Sandboxes"
          color={slot(1)}
          stale={q.stale}
          emptyText="No ended sandboxes"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent events</CardTitle>
          <CardDescription>Latest 100 events; select a row for the raw event data</CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState empty={!d?.recent.length} emptyText="No lifecycle events in this range">
            <div className="max-h-[28rem] overflow-auto">
              <Table>
                <TableHeader className="sticky top-0 bg-card">
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Event</TableHead>
                    <TableHead>Sandbox ID</TableHead>
                    <TableHead>Template</TableHead>
                    <TableHead>Details</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d?.recent.map((r, i) => (
                    <Fragment key={`${r.t}-${i}`}>
                      <TableRow className="cursor-pointer" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                        <TableCell className="text-xs tabular-nums">{timeFull(r.t)}</TableCell>
                        <TableCell className="text-xs">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="size-2.5 rounded-[2px]" style={{ background: typeColor(r.type, d.types) }} />
                            {typeLabel(r.type)}
                          </span>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          <Link
                            href={`/sandboxes/${encodeURIComponent(r.sandboxID)}`}
                            className="underline-offset-4 hover:underline"
                            onClick={(ev) => ev.stopPropagation()}
                          >
                            {r.sandboxID}
                          </Link>
                        </TableCell>
                        <TableCell className="text-xs">{tpl.get(r.templateID) ?? r.templateID}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{detailSummary(r.detail)}</TableCell>
                      </TableRow>
                      {open === i && (
                        <TableRow>
                          <TableCell colSpan={5}>
                            <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
                              {(() => {
                                try {
                                  return JSON.stringify(JSON.parse(r.detail), null, 2);
                                } catch {
                                  return r.detail || "(empty)";
                                }
                              })()}
                            </pre>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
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
