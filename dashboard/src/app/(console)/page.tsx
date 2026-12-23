"use client";

import { Activity, Box, Boxes, Pause, Server } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { StatusBadge } from "@/components/status-badge";
import { UsageBar } from "@/components/usage-bar";
import { useApi } from "@/lib/client/api";
import { bytes } from "@/lib/format";
import type { Overview } from "@/lib/types";

export default function OverviewPage() {
  const { data, error, isLoading } = useApi<Overview>("/api/overview");
  const ready = data?.nodes.filter((n) => n.status === "ready").length;

  return (
    <>
      <PageHeader
        title="Overview"
        description={data ? <code className="text-xs">{data.apiUrl}</code> : "Overall E2B cluster status"}
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="API"
          icon={Activity}
          value={data && (data.healthy ? "Healthy" : "Unhealthy")}
          hint={data?.domain}
        />
        <StatCard label="Nodes" icon={Server} value={data?.nodes.length} hint={data && `${ready} ready`} />
        <StatCard label="Running sandboxes" icon={Box} value={data?.sandboxes.running} />
        <StatCard label="Paused sandboxes" icon={Pause} value={data?.sandboxes.paused} />
        <StatCard label="Templates" icon={Boxes} value={data?.templates} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Sandboxes per node</CardTitle>
          <CardDescription>Orchestrator node load, refreshed every 10 seconds</CardDescription>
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
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.nodes.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="font-mono text-xs">{n.id}</TableCell>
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
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </QueryState>
        </CardContent>
      </Card>
    </>
  );
}
