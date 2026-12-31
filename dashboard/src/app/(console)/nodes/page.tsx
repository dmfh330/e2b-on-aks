"use client";

import { useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDialog, type ConfirmSpec } from "@/components/confirm-dialog";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { StatusBadge } from "@/components/status-badge";
import { UsageBar } from "@/components/usage-bar";
import { api, useApi } from "@/lib/client/api";
import { bytes, relative } from "@/lib/format";
import { managedStandby } from "@/lib/node-capacity";
import { useAccess } from "@/components/auth-gate";
import type { E2BNode, NodeStatus } from "@/lib/types";

// Keep in sync with the statuses allowed by /api/nodes/[id].
const TRANSITIONS: { status: NodeStatus; label: string; description: string; destructive?: boolean }[] = [
  { status: "ready", label: "Set ready", description: "The node accepts new sandboxes again." },
  { status: "standby", label: "Set standby", description: "The node stops accepting new sandboxes; existing sandboxes keep running." },
  {
    status: "draining",
    label: "Drain",
    description: "The node stops accepting new sandboxes and goes offline once existing sandboxes finish.",
    destructive: true,
  },
];

export default function NodesPage() {
  const { role } = useAccess();
  const { data, error, isLoading, mutate } = useApi<E2BNode[]>("/api/nodes");
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);

  return (
    <>
      <PageHeader title="Nodes" description="Orchestrator nodes found by API service discovery (one per AKS node)" />
      <Card>
        <CardContent>
          <QueryState error={error} data={data} loading={isLoading} empty={data?.length === 0} emptyText="No orchestrator nodes discovered">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Node</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Version</TableHead>
                  <TableHead className="text-right">Sandboxes</TableHead>
                  <TableHead className="text-right">Created / failed</TableHead>
                  <TableHead>CPU</TableHead>
                  <TableHead>Memory</TableHead>
                  <TableHead>HugePages</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.map((n) => {
                  const m = n.metrics;
                  return (
                    <TableRow key={n.id}>
                      <TableCell>
                        <div className="font-mono text-xs">{n.id}</div>
                        <div className="text-xs text-muted-foreground">
                          {n.machineInfo.cpuArchitecture} · {n.machineInfo.cpuModelName}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={n.status} />
                        {managedStandby(n) && <div className="mt-1 text-xs text-muted-foreground">Owner: {n.statusOwner}</div>}
                        <div className="mt-1 text-xs text-muted-foreground">{relative(n.statusChangedAt)}</div>
                      </TableCell>
                      <TableCell className="text-xs">
                        {n.version}
                        <div className="font-mono text-muted-foreground">{n.commit.slice(0, 7)}</div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {n.sandboxCount}
                        {n.sandboxStartingCount > 0 && (
                          <span className="text-muted-foreground"> (+{n.sandboxStartingCount})</span>
                        )}
                        {!!n.outstandingWork && <div className="text-xs text-muted-foreground">Work holds: {n.outstandingWork}</div>}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {n.createSuccesses} / <span className={n.createFails ? "text-destructive" : undefined}>{n.createFails}</span>
                      </TableCell>
                      <TableCell>
                        <UsageBar used={m.cpuPercent} total={100} label={`${m.allocatedCPU} / ${m.cpuCount} vCPU allocated`} />
                      </TableCell>
                      <TableCell>
                        <UsageBar
                          used={m.memoryUsedBytes}
                          total={m.memoryTotalBytes}
                          label={`${bytes(m.memoryUsedBytes)} / ${bytes(m.memoryTotalBytes)}`}
                        />
                      </TableCell>
                      <TableCell>
                        <UsageBar
                          used={m.hugePagesUsed}
                          total={m.hugePagesTotal}
                          label={bytes(m.hugePagesTotal * m.hugePageSizeBytes)}
                        />
                      </TableCell>
                      <TableCell>
                        <DropdownMenu>
                            <DropdownMenuTrigger disabled={role === "Viewer" || managedStandby(n)} render={<Button variant="ghost" size="icon-sm" aria-label="Actions" />}>
                            <MoreHorizontal />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {TRANSITIONS.map((t) => (
                              <DropdownMenuItem
                                key={t.status}
                                disabled={n.status === t.status}
                                variant={t.destructive ? "destructive" : "default"}
                                onClick={() =>
                                  setConfirm({
                                    title: `${t.label}: node ${n.id}?`,
                                    description: t.description,
                                    confirmText: "Confirm",
                                    success: `Node status changed to ${t.status}`,
                                    destructive: t.destructive,
                                    action: () =>
                                      api(`/api/nodes/${encodeURIComponent(n.id)}`, {
                                        method: "POST",
                                        body: JSON.stringify({ status: t.status }),
                                      }).then(() => mutate()),
                                  })
                                }
                              >
                                {t.label}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </QueryState>
        </CardContent>
      </Card>
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </>
  );
}
