"use client";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { StatusBadge } from "@/components/status-badge";
import { useApi } from "@/lib/client/api";
import { dateTime, relative } from "@/lib/format";
import type { Template } from "@/lib/types";

export default function TemplatesPage() {
  const { data, error, isLoading } = useApi<Template[]>("/api/templates", { refreshInterval: 30_000 });

  return (
    <>
      <PageHeader title="Templates" description="Sandbox templates available to the team (build artifacts live in Blob storage, shared by all nodes)" />
      <Card>
        <CardContent>
          <QueryState error={error} data={data} loading={isLoading} empty={data?.length === 0} emptyText="No templates yet">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Template ID</TableHead>
                  <TableHead>Build</TableHead>
                  <TableHead className="text-right">Resources</TableHead>
                  <TableHead className="text-right">Spawns</TableHead>
                  <TableHead>Last spawned</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.map((t) => (
                  <TableRow key={t.templateID}>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        {(t.names ?? t.aliases ?? []).join(", ") || "—"}
                        {t.public && <Badge variant="secondary">Public</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{t.templateID}</TableCell>
                    <TableCell>
                      <StatusBadge status={t.buildStatus} />
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums text-muted-foreground">
                      {t.cpuCount} vCPU · {t.memoryMB} MiB · {t.diskSizeMB} MiB disk
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{t.spawnCount}</TableCell>
                    <TableCell title={dateTime(t.lastSpawnedAt)}>{relative(t.lastSpawnedAt)}</TableCell>
                    <TableCell title={dateTime(t.updatedAt)}>{relative(t.updatedAt)}</TableCell>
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
