"use client";

import { useState } from "react";
import Image from "next/image";
import { Boxes, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header";
import { BuildWindowPanel } from "@/components/build-window";
import { QueryState } from "@/components/query-state";
import { StatusBadge } from "@/components/status-badge";
import { useApi } from "@/lib/client/api";
import { azureIcon, azureTypeLabel } from "@/lib/azure-icons";
import { shortType } from "@/lib/format";
import type { AzureSummary } from "@/lib/types";

const portal = (id: string) => `https://portal.azure.com/#@/resource${id}/overview`;

function TypeIcon({ type, className = "size-4" }: { type: string; className?: string }) {
  const src = azureIcon(type);
  if (!src) return <Boxes className={`${className} shrink-0 text-muted-foreground`} aria-hidden />;
  return <Image src={src} alt="" width={16} height={16} unoptimized className={`${className} shrink-0`} />;
}

export default function AzurePage() {
  const { data, error, isLoading } = useApi<AzureSummary>("/api/azure", { refreshInterval: 60_000 });
  const summary = data?.enabled ? data : undefined;
  const [type, setType] = useState<string | null>(null);

  const resources = summary?.resources ?? [];
  // Resource type groups, most common first; "All" is the default.
  const groups = [...Map.groupBy(resources, (r) => r.type)]
    .map(([t, list]) => ({ type: t, label: azureTypeLabel(t), count: list.length }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const selected = type && groups.some((g) => g.type === type) ? type : null;
  const rows = selected ? resources.filter((r) => r.type === selected) : resources;

  return (
    <>
      <PageHeader
        title="Azure Resources"
        description={summary ? `Subscription ${summary.subscriptionId} · Resource group ${summary.resourceGroup}` : "All resources in the deployment resource group"}
      />
      <BuildWindowPanel />
      <QueryState
        error={error ?? (data && !data.enabled ? data.reason : undefined)}
        data={data?.enabled ? data : undefined}
        loading={isLoading}
      >
        {summary?.cluster && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <TypeIcon type="Microsoft.ContainerService/managedClusters" className="size-5" />
                AKS {summary.cluster.name}
                <StatusBadge status={summary.cluster.powerState} />
              </CardTitle>
              <CardDescription>
                Kubernetes {summary.cluster.kubernetesVersion} · {summary.cluster.provisioningState}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Node pool</TableHead>
                    <TableHead>Mode</TableHead>
                    <TableHead>VM size</TableHead>
                    <TableHead className="text-right">Nodes</TableHead>
                    <TableHead>Autoscaling</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {summary.cluster.nodePools.map((p) => (
                    <TableRow key={p.name}>
                      <TableCell className="font-medium">{p.name}</TableCell>
                      <TableCell>{p.mode}</TableCell>
                      <TableCell className="font-mono text-xs">{p.vmSize}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.count ?? 0}</TableCell>
                      <TableCell className="text-xs">{p.autoScaling ? `${p.minCount} – ${p.maxCount}` : "Off"}</TableCell>
                      <TableCell>
                        <StatusBadge status={p.powerState} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}
        <Card>
          <CardHeader>
            <CardTitle>Resources</CardTitle>
            <CardDescription>
              {summary &&
                (selected
                  ? `${rows.length} of ${resources.length} resources · ${azureTypeLabel(selected)}`
                  : `${resources.length} resources in ${groups.length} types`)}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {groups.length > 0 && (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by resource type">
                <Button
                  size="sm"
                  variant={selected ? "outline" : "default"}
                  aria-pressed={!selected}
                  onClick={() => setType(null)}
                >
                  All
                  <span className="tabular-nums opacity-70">{resources.length}</span>
                </Button>
                {groups.map((g) => (
                  <Button
                    key={g.type}
                    size="sm"
                    variant={selected === g.type ? "default" : "outline"}
                    aria-pressed={selected === g.type}
                    title={g.type}
                    onClick={() => setType(selected === g.type ? null : g.type)}
                  >
                    <TypeIcon type={g.type} />
                    {g.label}
                    <span className="tabular-nums opacity-70">{g.count}</span>
                  </Button>
                ))}
              </div>
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>SKU</TableHead>
                  <TableHead>Region</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <TypeIcon type={r.type} />
                        <span>{r.name}</span>
                        <a
                          href={portal(r.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`Open ${r.name} in the Azure portal`}
                          title="Open in the Azure portal"
                        >
                          <ExternalLink className="size-3.5" />
                        </a>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground" title={r.type}>
                      {shortType(r.type)}
                    </TableCell>
                    <TableCell className="text-xs">{r.sku ?? "—"}</TableCell>
                    <TableCell className="text-xs">{r.location ?? "—"}</TableCell>
                    <TableCell>
                      <StatusBadge status={r.provisioningState} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </QueryState>
    </>
  );
}
