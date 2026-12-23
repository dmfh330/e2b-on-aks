"use client";

import { Archive, Database, HardDrive, Rows3 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { bytes, num, timeFull } from "@/lib/format";
import type { ObsStorage } from "@/lib/types";
import { RankedBars, slot } from "./obs-charts";
import { useObs } from "./obs-ui";

// Footprint of the ClickHouse tables behind this page (system.parts, active parts of databases default and otel).
export function StorageTab() {
  const q = useObs<ObsStorage>("storage", {}, 60_000);
  const tables = q.data?.tables ?? [];
  const sum = (k: "rows" | "bytesOnDisk" | "uncompressed" | "parts") => tables.reduce((a, t) => a + t[k], 0);
  const ratio = sum("bytesOnDisk") ? sum("uncompressed") / sum("bytesOnDisk") : 0;
  const name = (t: ObsStorage["tables"][number]) => `${t.database}.${t.table}`;

  return (
    <QueryState error={q.error} data={q.data} loading={q.first}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="On disk" icon={HardDrive} value={q.data && bytes(sum("bytesOnDisk"))} hint={`${tables.length} tables`} />
        <StatCard label="Uncompressed" icon={Archive} value={q.data && bytes(sum("uncompressed"))} hint={ratio ? `${num(ratio, 1)}× compression` : undefined} />
        <StatCard label="Rows" icon={Rows3} value={q.data && num(sum("rows"))} />
        <StatCard label="Active parts" icon={Database} value={q.data && num(sum("parts"))} hint="Merges keep this low" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <RankedBars
          title="Size on disk by table"
          data={tables.map((t) => ({ key: name(t), value: t.bytesOnDisk }))}
          format={bytes}
          valueLabel="On disk"
          limit={12}
          emptyText="No tables"
        />
        <RankedBars
          title="Rows by table"
          data={tables.map((t) => ({ key: name(t), value: t.rows }))}
          format={(v) => num(v)}
          valueLabel="Rows"
          color={slot(1)}
          limit={12}
          emptyText="No tables"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Tables</CardTitle>
          <CardDescription>
            Local MergeTree tables (the <code>Distributed</code> tables in front of them hold no data). otel tables keep 7 days.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState empty={!tables.length} emptyText="No tables">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Table</TableHead>
                  <TableHead className="text-right">Rows</TableHead>
                  <TableHead className="text-right">On disk</TableHead>
                  <TableHead className="text-right">Uncompressed</TableHead>
                  <TableHead className="text-right">Ratio</TableHead>
                  <TableHead className="text-right">Parts</TableHead>
                  <TableHead>Oldest</TableHead>
                  <TableHead>Newest</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tables.map((t) => (
                  <TableRow key={name(t)}>
                    <TableCell className="font-mono text-xs">{name(t)}</TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">{num(t.rows)}</TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">{bytes(t.bytesOnDisk)}</TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">{bytes(t.uncompressed)}</TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {t.bytesOnDisk ? `${num(t.uncompressed / t.bytesOnDisk, 1)}×` : "—"}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums">{num(t.parts)}</TableCell>
                    <TableCell className="text-xs tabular-nums">{t.minTime ? timeFull(t.minTime) : "—"}</TableCell>
                    <TableCell className="text-xs tabular-nums">{t.maxTime ? timeFull(t.maxTime) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </QueryState>
        </CardContent>
      </Card>
    </QueryState>
  );
}
