"use client";

import { useState } from "react";
import Link from "next/link";
import { Activity, MoreHorizontal, Pause, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDialog, type ConfirmSpec } from "@/components/confirm-dialog";
import { useAccess } from "@/components/auth-gate";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { miningRowHighlight, SandboxMiningBadge } from "@/components/sandbox-mining-assessment";
import { SandboxMiningInfo } from "@/components/sandbox-mining-info";
import { SandboxScanBadge, scanHighlight, scanRule } from "@/components/sandbox-scan-assessment";
import { StatusBadge } from "@/components/status-badge";
import { api, useApi } from "@/lib/client/api";
import { dateTime, relative } from "@/lib/format";
import type { Sandbox } from "@/lib/types";

export default function SandboxesPage() {
  const { data, error, isLoading, mutate, isValidating } = useApi<Sandbox[]>("/api/sandboxes");
  const [q, setQ] = useState("");

  const keyword = q.trim().toLowerCase();
  const rows = (data ?? []).filter(
    (s) =>
      !keyword ||
      [s.sandboxID, s.templateID, s.alias, s.nodeID].some((v) => v?.toLowerCase().includes(keyword)),
  );
  const nodes = new Set(data?.filter((s) => s.nodeID).map((s) => s.nodeID)).size;
  const miningFlags = data?.filter((s) => miningRowHighlight(s.miningAssessment)).length ?? 0;
  const suspectedScans = data?.filter((s) => s.scanAssessment?.status === "suspected").length ?? 0;

  return (
    <>
      <PageHeader
        title="Sandboxes"
        description={data && `${data.length} total, running sandboxes spread across ${nodes} node(s)`}
        actions={
          <>
            <Input placeholder="Search ID / template / node" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
            <Button variant="outline" size="icon" onClick={() => mutate()} disabled={isValidating} aria-label="Refresh">
              <RefreshCw className={isValidating ? "animate-spin" : undefined} />
            </Button>
          </>
        }
      />
      <Card>
        <CardHeader>
          <CardTitle><h2>Abuse monitoring</h2></CardTitle>
          <CardDescription>
            {data && <>{miningFlags} flagged by mining detection · {suspectedScans} flagged by scan detection in the last hour. </>}
            Select a sandbox to review its evidence, or open <Link className="underline" href="/observability?tab=egress-review">Egress review</Link> for scan history.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState error={error} data={data} loading={isLoading}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Sandbox ID</TableHead>
                  <TableHead>Source template</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>
                    <div className="flex items-center gap-1">
                      Mining detection
                      <SandboxMiningInfo />
                    </div>
                  </TableHead>
                  <TableHead title={scanRule}>Scan detection (1h)</TableHead>
                  <TableHead>Node</TableHead>
                  <TableHead className="text-right">Resources</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={10} className="py-8 text-center text-muted-foreground">
                      {keyword ? "No matching sandboxes" : "No sandboxes"}
                    </TableCell>
                  </TableRow>
                )}
                {rows.map((s) => (
                  <TableRow
                    key={s.sandboxID}
                    className={s.scanAssessment?.status === "suspected" ? scanHighlight : miningRowHighlight(s.miningAssessment)}
                  >
                    <TableCell className="font-mono text-xs">
                      <Link href={`/sandboxes/${encodeURIComponent(s.sandboxID)}`} className="underline-offset-4 hover:underline">
                        {s.sandboxID}
                      </Link>
                    </TableCell>
                    <TableCell>
                      {s.alias && s.alias !== s.templateID && <div>{s.alias}</div>}
                      <div className="font-mono text-xs text-muted-foreground">{s.templateID}</div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={s.state} />
                    </TableCell>
                    <TableCell><SandboxMiningBadge assessment={s.miningAssessment} /></TableCell>
                    <TableCell><SandboxScanBadge assessment={s.scanAssessment} /></TableCell>
                    <TableCell className="font-mono text-xs">{s.nodeID ?? "—"}</TableCell>
                    <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                      {s.cpuCount} vCPU · {s.memoryMB} MiB
                    </TableCell>
                    <TableCell title={dateTime(s.startedAt)}>{relative(s.startedAt)}</TableCell>
                    <TableCell title={dateTime(s.endAt)}>{relative(s.endAt)}</TableCell>
                    <TableCell>
                      <SandboxActions sandbox={s} onDone={() => mutate()} />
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

function SandboxActions({ sandbox, onDone }: { sandbox: Sandbox; onDone: () => void }) {
  const { role } = useAccess();
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);
  const id = encodeURIComponent(sandbox.sandboxID);

  return (
    <div className="flex justify-end">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Actions" />}>
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem render={<Link href={`/sandboxes/${id}`} />}>
            <Activity />
            Metrics and logs
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={role === "Viewer" || sandbox.state !== "running"}
            onClick={() =>
              setConfirm({
                title: "Pause sandbox?",
                description: `The memory and filesystem of sandbox ${sandbox.sandboxID} will be snapshotted to Blob storage; it can later be resumed on any node.`,
                confirmText: "Pause",
                success: "Sandbox paused",
                action: () => api(`/api/sandboxes/${id}/pause`, { method: "POST" }).then(onDone),
              })
            }
          >
            <Pause />
            Pause
          </DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            disabled={role !== "Administrator"}
            onClick={() =>
              setConfirm({
                title: "Kill sandbox?",
                description: `Sandbox ${sandbox.sandboxID} will be destroyed immediately. This cannot be undone.`,
                confirmText: "Kill",
                success: "Sandbox killed",
                destructive: true,
                action: () => api(`/api/sandboxes/${id}`, { method: "DELETE" }).then(onDone),
              })
            }
          >
            <Trash2 />
            Kill
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
