"use client";

import Link from "next/link";
import { Activity, Box, Boxes, MemoryStick, Pause, Server } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { StatusBadge } from "@/components/status-badge";
import { TimeSeriesChart } from "@/components/time-series-chart";
import { UsageBar } from "@/components/usage-bar";
import { useApi } from "@/lib/client/api";
import { bytes, num } from "@/lib/format";
import { capacity, readyCapacity } from "@/lib/node-capacity";
import type { Overview, TeamMetrics } from "@/lib/types";

export default function OverviewPage() {
  const { data, error, isLoading } = useApi<Overview>("/api/overview");
  const ready = data && readyCapacity(data.nodes);
  const activity = useApi<TeamMetrics>(data?.healthy ? "/api/metrics/team?range=1h" : null, { refreshInterval: 30_000 });
  const series = activity.data?.series.map((p) => ({
    t: p.timestampUnix, concurrent: p.concurrentSandboxes, rate: p.sandboxStartRate,
  })) ?? [];
  const domain: [number, number] | undefined = activity.data && [activity.data.start, activity.data.end];

  return (
    <>
      <PageHeader
        title="Overview"
        description={data ? <code className="text-xs">{data.apiUrl}</code> : "Overall E2B cluster status"}
      />
      {ready && !error && (ready.count < 2 || (ready.largest !== null && ready.largest < 512 * 1024 ** 2)) && (
        <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
          {ready.count < 2
            ? "Fewer than two orchestrators are ready. Cross-node recovery may be unavailable."
            : "No ready node has 512 MiB of estimated sandbox memory available."}{" "}
          <Link className="underline" href="/nodes">Check nodes</Link>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard
          label="API"
          icon={Activity}
          value={data && (data.healthy ? "Healthy" : "Unhealthy")}
          hint={data?.domain}
        />
        <StatCard label="Ready nodes" icon={Server} value={ready && `${ready.count} / ${data?.nodes.length}`} hint="Orchestrators" />
        <StatCard
          label="Est. headroom" icon={MemoryStick}
          value={ready && (ready.available === null ? "Unknown" : bytes(ready.available))}
          hint={ready && ready.largest !== null ? `${bytes(ready.largest)} max per node` : "Ready nodes only"}
        />
        <StatCard label="Running sandboxes" icon={Box} value={data?.sandboxes.running} />
        <StatCard label="Paused sandboxes" icon={Pause} value={data?.sandboxes.paused} />
        <StatCard label="Templates" icon={Boxes} value={data?.templates} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Sandboxes per node</CardTitle>
          <CardDescription>Updated every 10 seconds. Sandbox memory uses the greater of allocated memory and claimed hugepages.</CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState error={error} data={data} loading={isLoading} empty={data?.nodes.length === 0} emptyText="No orchestrator nodes discovered">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Node</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Sandboxes</TableHead>
                  <TableHead>CPU</TableHead>
                  <TableHead>Memory</TableHead>
                  <TableHead>Sandbox memory</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.nodes.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="font-mono text-xs"><Link className="hover:underline" href="/nodes">{n.id}</Link></TableCell>
                    <TableCell>
                      <StatusBadge status={n.status} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {n.sandboxCount}
                      {n.maxSandboxes > 0 && <span className="text-muted-foreground"> / {n.maxSandboxes}</span>}
                    </TableCell>
                    <TableCell>
                      <UsageBar used={n.metrics.cpuPercent} total={100} label={`${n.metrics.cpuCount} vCPU`} />
                    </TableCell>
                    <TableCell>
                      <UsageBar
                        used={n.metrics.memoryUsedBytes}
                        total={n.metrics.memoryTotalBytes}
                        label={bytes(n.metrics.memoryTotalBytes)}
                      />
                    </TableCell>
                    <TableCell>
                      <SandboxMemory metrics={n.metrics} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </QueryState>
        </CardContent>
      </Card>
      {data?.healthy && (
        <QueryState data={activity.data} error={activity.error} loading={activity.isLoading}>
          <div className="grid gap-4 lg:grid-cols-2">
            <TimeSeriesChart
              title="Concurrent sandboxes" description="Running across the team · last hour"
              data={series} domain={domain} step syncId="overview"
              series={[{ key: "concurrent", label: "Running", color: "var(--chart-1)" }]}
              format={(v) => num(v, 1)}
            />
            <TimeSeriesChart
              title="Sandbox start rate" description="Starts per second · last hour"
              data={series} domain={domain} syncId="overview"
              series={[{ key: "rate", label: "Start rate", color: "var(--chart-3)" }]}
              format={(v) => `${num(v, 3)}/s`}
            />
          </div>
        </QueryState>
      )}
    </>
  );
}

function SandboxMemory({ metrics }: { metrics: Overview["nodes"][number]["metrics"] }) {
  const c = capacity(metrics);
  if (!c) return "Unknown";
  return <UsageBar used={c.demand} total={c.total} label={`${bytes(c.demand)} / ${bytes(c.total)}`} />;
}
