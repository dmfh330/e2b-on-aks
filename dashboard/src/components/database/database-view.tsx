"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Eye, Table2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { TableBrowser } from "@/components/database/table-browser";
import { useApi } from "@/lib/client/api";
import { num } from "@/lib/format";
import { parseTableParam, tableHref } from "@/lib/db";
import type { DbFilter, DbOverview } from "@/lib/types";

/** /database: the table list, or the browser for ?table=schema.name. */
export function DatabaseView() {
  const params = useSearchParams();
  const raw = params.get("table");
  const table = parseTableParam(raw);
  if (!table) return <TablesOverview />;

  let filters: DbFilter[] = [];
  try {
    const parsed: unknown = JSON.parse(params.get("where") ?? "[]");
    if (Array.isArray(parsed)) filters = parsed as DbFilter[];
  } catch {}
  // Keyed by table and initial filters so navigating between tables resets paging, sorting and filters.
  return <TableBrowser key={`${raw}|${params.get("where") ?? ""}`} schema={table.schema} name={table.name} initialFilters={filters} />;
}

function TablesOverview() {
  const { data, error, isLoading } = useApi<DbOverview>("/api/db", { refreshInterval: 30_000 });
  const [q, setQ] = useState("");
  const db = data?.enabled ? data : undefined;
  const keyword = q.trim().toLowerCase();
  const tables = (db?.tables ?? []).filter((t) => !keyword || `${t.schema}.${t.name}`.toLowerCase().includes(keyword));
  const schemas = Map.groupBy(tables, (t) => t.schema);

  return (
    <>
      <PageHeader
        title="Database"
        description={
          db
            ? `${db.database} on ${db.host} · PostgreSQL ${db.serverVersion} · ${db.tables.length} tables and views (read-only)`
            : "Tables in the E2B PostgreSQL database (read-only)"
        }
        actions={<Input placeholder="Search tables" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />}
      />
      <QueryState
        error={error ?? (data && !data.enabled ? data.reason : undefined)}
        data={data?.enabled ? data : undefined}
        loading={isLoading}
        empty={!!db && tables.length === 0}
        emptyText="No tables"
      >
        {[...schemas].map(([schema, list]) => (
          <Card key={schema}>
            <CardHeader>
              <CardTitle>Schema {schema}</CardTitle>
              <CardDescription>{list.length === 1 ? "1 table or view" : `${list.length} tables and views`}</CardDescription>
            </CardHeader>
            <CardContent>
              {/* Fixed layout so the columns line up across the schema cards. */}
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-2/5">Name</TableHead>
                    <TableHead className="w-36">Kind</TableHead>
                    <TableHead className="w-24 text-right">Columns</TableHead>
                    <TableHead className="w-28 text-right">Rows</TableHead>
                    <TableHead>Comment</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((t) => {
                    const Icon = t.kind.includes("view") ? Eye : Table2;
                    return (
                      <TableRow key={t.name}>
                        <TableCell>
                          <Link href={tableHref(t.schema, t.name)} className="inline-flex max-w-full items-center gap-2 font-medium hover:underline">
                            <Icon className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate">{t.name}</span>
                          </Link>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{t.kind}</Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{t.columnCount}</TableCell>
                        <TableCell className="text-right tabular-nums" title={t.rowsExact ? undefined : "Estimate"}>
                          {t.rowsExact ? "" : "~"}
                          {num(t.rows)}
                        </TableCell>
                        <TableCell className="max-w-md truncate text-xs text-muted-foreground">{t.comment ?? ""}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ))}
      </QueryState>
    </>
  );
}
