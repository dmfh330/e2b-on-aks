"use client";

import Link from "next/link";
import { Activity, Gauge, Info, Pause, Rocket } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { TimeSeriesChart } from "@/components/time-series-chart";
import { UsageBar } from "@/components/usage-bar";
import { useApi } from "@/lib/client/api";
import { bytes, num, relative, timeFull } from "@/lib/format";
import type { MaxTeamMetric, MetricRange, Sandbox, SandboxMetricsMap, TeamMetrics } from "@/lib/types";

const rate = (v: number) => `${num(v, 3)}/s`;

function peakHint(m?: MaxTeamMetric) {
  if (!m) return undefined;
  return m.timestampUnix ? `at ${timeFull(m.timestampUnix)}` : "No data in this range";
}

// Team-level view served by the E2B API (GET /teams/{teamID}/metrics, /sandboxes, /sandboxes/metrics).
export function OverviewTab({ range }: { range: MetricRange }) {
  const team = useApi<TeamMetrics>(`/api/metrics/team?range=${range}`, { keepPreviousData: true, refreshInterval: 30_000 });
  const sandboxes = useApi<Sandbox[]>("/api/sandboxes");
  const latest = useApi<SandboxMetricsMap>("/api/sandboxes/metrics");

  const t = team.data;
  const stale = !!t && t.range !== range;
  const points = (t?.series ?? []).map((m) => ({
    t: m.timestampUnix,
    concurrent: m.concurrentSandboxes,
    startRate: m.sandboxStartRate,
  }));
  const running = (sandboxes.data ?? []).filter((s) => s.state === "running");
  const paused = (sandboxes.data ?? []).filter((s) => s.state === "paused");
  const noData = !!t && !stale && t.series.length === 0 && !t.peakConcurrent.timestampUnix;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Running now" icon={Activity} value={sandboxes.data && running.length} hint="Live from the API" />
        <StatCard label="Paused" icon={Pause} value={sandboxes.data && paused.length} hint="Snapshots in Blob storage" />
        <StatCard
          label="Peak concurrent"
          icon={Gauge}
          value={t && num(t.peakConcurrent.value)}
          hint={peakHint(t?.peakConcurrent)}
        />
        <StatCard
          label="Peak start rate"
          icon={Rocket}
          value={t && rate(t.peakStartRate.value)}
          hint={peakHint(t?.peakStartRate)}
        />
      </div>

      {noData && (
        <div className="flex gap-2 rounded-lg border bg-muted/40 p-4 text-sm text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" />
          <p>
            No metrics recorded in this range yet. The API, client-proxy and orchestrators export metrics through the
            built-in OpenTelemetry collector (chart value <code>otelCollector.enabled</code>); new samples appear within
            a minute of sandbox activity.
          </p>
        </div>
      )}

      <QueryState error={team.error} data={team.data} loading={team.isLoading && !t}>
        <div className="grid gap-4 lg:grid-cols-2">
          <TimeSeriesChart
            title="Concurrent sandboxes"
            description="Running sandboxes of the team (GET /teams/{teamID}/metrics)"
            data={points}
            series={[{ key: "concurrent", label: "Concurrent sandboxes", color: "var(--chart-1)" }]}
            format={(v) => num(v, 1)}
            domain={t && [t.start, t.end]}
            step
            stale={stale}
          />
          <TimeSeriesChart
            title="Sandbox start rate"
            description="Sandboxes started per second, averaged over each step"
            data={points}
            series={[{ key: "startRate", label: "Start rate", color: "var(--chart-1)" }]}
            format={rate}
            domain={t && [t.start, t.end]}
            stale={stale}
          />
        </div>
      </QueryState>

      <Card>
        <CardHeader>
          <CardTitle>Running sandboxes</CardTitle>
          <CardDescription>
            Latest CPU, memory and disk sample of each sandbox (GET /sandboxes/metrics). Open a sandbox for its history
            and logs.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState
            error={sandboxes.error ?? latest.error}
            data={sandboxes.data}
            loading={sandboxes.isLoading}
            empty={running.length === 0}
            emptyText="No running sandboxes"
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Sandbox ID</TableHead>
                  <TableHead>Template</TableHead>
                  <TableHead>Node</TableHead>
                  <TableHead>CPU</TableHead>
                  <TableHead>Memory</TableHead>
                  <TableHead>Disk</TableHead>
                  <TableHead>Sampled</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {running.map((s) => {
                  const m = latest.data?.[s.sandboxID];
                  return (
                    <TableRow key={s.sandboxID}>
                      <TableCell className="font-mono text-xs">
                        <Link href={`/sandboxes/${encodeURIComponent(s.sandboxID)}`} className="underline-offset-4 hover:underline">
                          {s.sandboxID}
                        </Link>
                      </TableCell>
                      <TableCell>{s.alias ?? <span className="font-mono text-xs">{s.templateID}</span>}</TableCell>
                      <TableCell className="font-mono text-xs">{s.nodeID ?? "—"}</TableCell>
                      {m ? (
                        <>
                          <TableCell>
                            <UsageBar used={m.cpuUsedPct} total={100} label={`${m.cpuCount} vCPU`} />
                          </TableCell>
                          <TableCell>
                            <UsageBar used={m.memUsed} total={m.memTotal} label={`${bytes(m.memUsed)} / ${bytes(m.memTotal)}`} />
                          </TableCell>
                          <TableCell>
                            <UsageBar used={m.diskUsed} total={m.diskTotal} label={`${bytes(m.diskUsed)} / ${bytes(m.diskTotal)}`} />
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground" title={timeFull(m.timestampUnix)}>
                            {relative(new Date(m.timestampUnix * 1000).toISOString())}
                          </TableCell>
                        </>
                      ) : (
                        <TableCell colSpan={4} className="text-xs text-muted-foreground">
                          {latest.isLoading ? "Loading…" : "No sample yet"}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </QueryState>
        </CardContent>
      </Card>
    </>
  );
}
