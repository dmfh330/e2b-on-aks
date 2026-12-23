"use client";

import { AlertOctagon, AlertTriangle, FileText, Info } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { num, relative, timeFull } from "@/lib/format";
import type { ObsLogs } from "@/lib/types";
import type { Filters } from "./filters";
import { ChartCard, LegendRow, slot, TimeBarChart } from "./obs-charts";
import { useObs } from "./obs-ui";
import { pct } from "./obs-units";

// Log levels carry state, so error / warn wear the reserved status colors (always next to the level name);
// info is the first categorical slot and debug a neutral gray.
const LEVEL_COLOR: Record<string, string> = {
  error: "var(--status-critical)",
  warn: "var(--status-warning)",
  info: slot(0),
  debug: "var(--muted-foreground)",
};
const LEVEL_ORDER = ["error", "warn", "info", "debug"];
const levelColor = (l: string, i: number) => LEVEL_COLOR[l] ?? slot(i + 2);
const levelLabel = (l: string) => l.charAt(0).toUpperCase() + l.slice(1);

function LevelBadge({ level }: { level: string }) {
  const Icon = level === "error" ? AlertOctagon : level === "warn" ? AlertTriangle : Info;
  return (
    <span className="inline-flex items-center gap-1 text-xs">
      <Icon className="size-3.5" style={{ color: LEVEL_COLOR[level] ?? "var(--muted-foreground)" }} />
      {levelLabel(level)}
    </span>
  );
}

// Structured logs of envd, the orchestrator, the template manager and the API (table sandbox_logs).
export function LogsTab({ f }: { f: Filters }) {
  const q = useObs<ObsLogs>("logs", { range: f.range, service: f.service, level: f.level, sandbox: f.sandbox });
  const d = q.data;
  const levels = d?.levels ?? [];
  const series = levels.map((l, i) => ({ key: l, label: levelLabel(l), color: levelColor(l, i) }));
  // Bottom of the stack = most severe, so errors stay visible next to the baseline.
  const stacked = [...series].sort((a, b) => LEVEL_ORDER.indexOf(a.key) - LEVEL_ORDER.indexOf(b.key));
  const sumLevel = (l: string) => (d?.series ?? []).reduce((a, p) => a + (p[l] ?? 0), 0);
  const maxService = Math.max(1, ...(d?.byService ?? []).map((s) => s.total as number));

  return (
    <QueryState error={q.error} data={q.data} loading={q.first}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Log lines" icon={FileText} value={d && num(d.total)} />
        <StatCard
          label="Errors"
          icon={AlertOctagon}
          value={d && num(sumLevel("error"))}
          hint={d && d.total ? `${pct((sumLevel("error") / d.total) * 100)} of lines` : undefined}
        />
        <StatCard
          label="Warnings"
          icon={AlertTriangle}
          value={d && num(sumLevel("warn"))}
          hint={d && d.total ? `${pct((sumLevel("warn") / d.total) * 100)} of lines` : undefined}
        />
        <StatCard label="Services" icon={Info} value={d && num(d.byService.length)} hint={d?.byService.map((s) => s.service).join(", ")} />
      </div>

      <TimeBarChart
        title="Log volume"
        description="Lines per bucket, stacked by level"
        data={d?.series ?? []}
        series={stacked}
        domain={d && [d.start, d.end]}
        stale={q.stale}
        emptyText="No logs in this range"
      />

      <ChartCard
        title="Volume by service"
        description="Lines per service, split by level"
        stale={q.stale}
        empty={!d?.byService.length}
        height=""
        chart={() => (
          <div className="space-y-3">
            <LegendRow legend={stacked} />
            {d?.byService.map((s) => (
              <div key={s.service} className="grid grid-cols-[10rem_1fr_4rem] items-center gap-3 text-xs">
                <span className="truncate font-medium" title={s.service}>
                  {s.service}
                </span>
                <div
                  className="flex h-4 gap-0.5"
                  style={{ width: `${((s.total as number) / maxService) * 100}%` }}
                  title={stacked.map((l) => `${l.label}: ${num((s[l.key] as number) ?? 0)}`).join(" · ")}
                >
                  {stacked
                    .filter((l) => s[l.key])
                    .map((l, i, arr) => (
                      <span
                        key={l.key}
                        className={i === arr.length - 1 ? "rounded-r" : ""}
                        style={{ background: l.color, flexGrow: s[l.key] as number, minWidth: 2 }}
                      />
                    ))}
                </div>
                <span className="text-right font-mono tabular-nums">{num(s.total as number)}</span>
              </div>
            ))}
          </div>
        )}
        table={() => (
          <Table>
            <TableHeader className="sticky top-0 bg-card">
              <TableRow>
                <TableHead>Service</TableHead>
                {stacked.map((l) => (
                  <TableHead key={l.key} className="text-right">
                    {l.label}
                  </TableHead>
                ))}
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d?.byService.map((s) => (
                <TableRow key={s.service}>
                  <TableCell className="text-xs">{s.service}</TableCell>
                  {stacked.map((l) => (
                    <TableCell key={l.key} className="text-right font-mono text-xs tabular-nums">
                      {num((s[l.key] as number) ?? 0)}
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-mono text-xs tabular-nums">{num(s.total as number)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      />

      <Card>
        <CardHeader>
          <CardTitle>Top messages</CardTitle>
          <CardDescription>Identical messages grouped, errors and warnings first (up to 100)</CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState empty={!d?.topMessages.length} emptyText="No logs in this range">
            <div className="max-h-[32rem] overflow-auto">
              <Table>
                <TableHeader className="sticky top-0 bg-card">
                  <TableRow>
                    <TableHead>Level</TableHead>
                    <TableHead>Service</TableHead>
                    <TableHead>Message</TableHead>
                    <TableHead className="text-right">Count</TableHead>
                    <TableHead>Last seen</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d?.topMessages.map((m, i) => (
                    <TableRow key={i}>
                      <TableCell>
                        <LevelBadge level={m.level} />
                      </TableCell>
                      <TableCell className="text-xs">{m.service}</TableCell>
                      <TableCell className="max-w-xl font-mono text-xs break-all whitespace-normal">{m.message}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{num(m.count)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground" title={timeFull(m.last)}>
                        {relative(new Date(m.last * 1000).toISOString())}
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
