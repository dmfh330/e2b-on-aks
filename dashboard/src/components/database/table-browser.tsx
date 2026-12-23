"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Filter,
  KeyRound,
  Link2,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { useApi } from "@/lib/client/api";
import { num } from "@/lib/format";
import { FILTER_OP_LABELS, UNARY_OPS, opsFor, tableHref } from "@/lib/db";
import type { DbColumn, DbFilter, DbFilterOp, DbRows, DbTable } from "@/lib/types";
import { cn } from "@/lib/utils";

const PAGE_SIZES = [25, 50, 100, 200];

function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

type Sort = { column: string; dir: "asc" | "desc" } | null;
type DraftFilter = DbFilter & { id: number };

let nextId = 1;

export function TableBrowser({ schema, name, initialFilters }: { schema: string; name: string; initialFilters: DbFilter[] }) {
  const base = `/api/db/${encodeURIComponent(schema)}/${encodeURIComponent(name)}`;
  const meta = useApi<DbTable>(base, { refreshInterval: 0 });
  const table = meta.data;

  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<DraftFilter[]>(() => initialFilters.map((f) => ({ ...f, id: nextId++ })));
  const [sort, setSort] = useState<Sort>(null);
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);

  // Only complete filters are sent; values are debounced so typing does not fire a query per keystroke.
  const active = filters
    .filter((f) => f.column && (UNARY_OPS.includes(f.op) || (f.value ?? "") !== ""))
    .map(({ column, op, value }) => ({ column, op, ...(UNARY_OPS.includes(op) ? {} : { value }) }));
  const query = useDebounced(JSON.stringify({ q: search.trim(), f: active }));

  // Back to the first page whenever the result set changes.
  const [lastQuery, setLastQuery] = useState(query);
  if (lastQuery !== query) {
    setLastQuery(query);
    setPage(0);
  }

  const { q, f } = JSON.parse(query) as { q: string; f: DbFilter[] };
  const params = new URLSearchParams({ limit: String(pageSize), offset: String(page * pageSize) });
  if (q) params.set("q", q);
  if (f.length) params.set("filters", JSON.stringify(f));
  if (sort) {
    params.set("sort", sort.column);
    params.set("dir", sort.dir);
  }
  const rows = useApi<DbRows>(table ? `${base}/rows?${params}` : null, {
    refreshInterval: 0,
    keepPreviousData: true,
  });
  const data = rows.data;

  const toggleSort = (column: string) =>
    setSort((s) => (s?.column !== column ? { column, dir: "asc" } : s.dir === "asc" ? { column, dir: "desc" } : null));

  const addFilter = (column = table?.columns[0]?.name ?? "", op: DbFilterOp = "eq", value = "") =>
    setFilters((fs) => [...fs, { id: nextId++, column, op, value }]);

  const from = data && data.rows.length ? data.offset + 1 : 0;
  const to = data ? data.offset + data.rows.length : 0;

  return (
    <>
      <PageHeader
        title={`${schema}.${name}`}
        description={
          table && (
            <>
              {table.kind} · {table.columns.length} columns
              {data?.total != null && ` · ${num(data.total)} matching rows`}
              {table.comment && ` · ${table.comment}`}
            </>
          )
        }
        actions={
          <Button
            variant="outline"
            size="icon"
            aria-label="Refresh"
            onClick={() => {
              meta.mutate();
              rows.mutate();
            }}
            disabled={rows.isValidating}
          >
            <RefreshCw className={rows.isValidating ? "animate-spin" : undefined} />
          </Button>
        }
      />
      <QueryState error={meta.error} data={meta.data} loading={meta.isLoading}>
        {table && (
          <Tabs defaultValue="data">
            <TabsList>
              <TabsTrigger value="data">Data</TabsTrigger>
              <TabsTrigger value="structure">Structure</TabsTrigger>
            </TabsList>

            <TabsContent value="data" className="space-y-4">
              <Card>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      placeholder="Search all columns"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="w-64"
                      aria-label="Search all columns"
                    />
                    <Button variant="outline" size="sm" onClick={() => addFilter()}>
                      <Plus />
                      Add filter
                    </Button>
                    {filters.length > 0 && (
                      <Button variant="ghost" size="sm" onClick={() => setFilters([])}>
                        Clear filters
                      </Button>
                    )}
                  </div>
                  {filters.map((flt) => (
                    <FilterRow
                      key={flt.id}
                      filter={flt}
                      columns={table.columns}
                      onChange={(next) => setFilters((fs) => fs.map((x) => (x.id === flt.id ? { ...next, id: x.id } : x)))}
                      onRemove={() => setFilters((fs) => fs.filter((x) => x.id !== flt.id))}
                    />
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardContent className="space-y-3">
                  <QueryState
                    error={rows.error}
                    data={data}
                    loading={rows.isLoading && !data}
                    empty={!!data && data.rows.length === 0}
                    emptyText="No rows"
                  >
                    <div className={cn("transition-opacity", rows.isValidating && "opacity-60")}>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            {table.columns.map((c) => (
                              <TableHead key={c.name} className="whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => toggleSort(c.name)}
                                  disabled={c.redacted}
                                  className="inline-flex items-center gap-1 enabled:hover:text-foreground"
                                  title={`${c.type}${c.nullable ? "" : " not null"} · ${c.redacted ? "values redacted" : "click to sort"}`}
                                >
                                  {c.primaryKey && <KeyRound className="size-3 text-amber-500" aria-label="Primary key" />}
                                  {c.references && <Link2 className="size-3 text-sky-500" aria-label="Foreign key" />}
                                  {c.name}
                                  {sort?.column === c.name ? (
                                    sort.dir === "asc" ? (
                                      <ArrowUp className="size-3" />
                                    ) : (
                                      <ArrowDown className="size-3" />
                                    )
                                  ) : (
                                    <ArrowUpDown className="size-3 opacity-30" />
                                  )}
                                </button>
                                <div className="text-[10px] font-normal text-muted-foreground">{c.type}</div>
                              </TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {data?.rows.map((r, i) => (
                            <TableRow key={i} className="cursor-pointer" onClick={() => setSelected(r)}>
                              {table.columns.map((c) => (
                                <TableCell key={c.name} className="max-w-80 truncate font-mono text-xs">
                                  <Cell value={r[c.name]} column={c} />
                                </TableCell>
                              ))}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </QueryState>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                    <span className="tabular-nums">
                      {data &&
                        (data.total != null
                          ? `Rows ${num(from)}–${num(to)} of ${num(data.total)}`
                          : `Rows ${num(from)}–${num(to)}`)}
                    </span>
                    <div className="flex items-center gap-2">
                      <span>Rows per page</span>
                      <Select
                        value={String(pageSize)}
                        onValueChange={(v) => {
                          setPageSize(Number(v));
                          setPage(0);
                        }}
                      >
                        <SelectTrigger size="sm" aria-label="Rows per page">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {PAGE_SIZES.map((n) => (
                            <SelectItem key={n} value={String(n)}>
                              {n}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label="Previous page"
                        disabled={page === 0}
                        onClick={() => setPage((p) => Math.max(0, p - 1))}
                      >
                        <ChevronLeft />
                      </Button>
                      <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label="Next page"
                        disabled={!data?.hasMore}
                        onClick={() => setPage((p) => p + 1)}
                      >
                        <ChevronRight />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="structure">
              <Structure table={table} />
            </TabsContent>
          </Tabs>
        )}
      </QueryState>

      <RowSheet
        row={selected}
        table={table}
        onClose={() => setSelected(null)}
        onFilter={(column, value) => {
          addFilter(column, "eq", value);
          setSelected(null);
        }}
      />
    </>
  );
}

function FilterRow({
  filter,
  columns,
  onChange,
  onRemove,
}: {
  filter: DbFilter;
  columns: DbColumn[];
  onChange: (f: DbFilter) => void;
  onRemove: () => void;
}) {
  const col = columns.find((c) => c.name === filter.column);
  const ops = opsFor(col);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Filter className="size-4 text-muted-foreground" />
      <Select
        value={filter.column}
        onValueChange={(v) => {
          const next = columns.find((c) => c.name === v);
          onChange({ ...filter, column: String(v), op: opsFor(next).includes(filter.op) ? filter.op : "eq" });
        }}
      >
        <SelectTrigger size="sm" className="min-w-40" aria-label="Column">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {columns.map((c) => (
            <SelectItem key={c.name} value={c.name}>
              {c.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={filter.op}
        items={ops.map((o) => ({ value: o, label: FILTER_OP_LABELS[o] }))}
        onValueChange={(v) => onChange({ ...filter, op: v as DbFilterOp })}
      >
        <SelectTrigger size="sm" className="min-w-32" aria-label="Operator">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ops.map((o) => (
            <SelectItem key={o} value={o}>
              {FILTER_OP_LABELS[o]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!UNARY_OPS.includes(filter.op) && (
        <Input
          value={filter.value ?? ""}
          onChange={(e) => onChange({ ...filter, value: e.target.value })}
          placeholder={col ? placeholderFor(col) : "Value"}
          className="h-7 w-64"
          aria-label="Value"
        />
      )}
      <Button variant="ghost" size="icon-sm" onClick={onRemove} aria-label="Remove filter">
        <X />
      </Button>
    </div>
  );
}

function placeholderFor(c: DbColumn): string {
  if (c.category === "D") return "e.g. 2026-01-31 or 2026-01-31 12:00:00+00";
  if (c.category === "N") return "Number";
  if (c.category === "B") return "true / false";
  return "Value";
}

/** Text form of a cell value, used for display, copy and "filter by value". */
function text(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function Cell({ value, column }: { value: unknown; column: DbColumn }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground/60 italic">NULL</span>;
  if (typeof value === "boolean")
    return <Badge variant={value ? "secondary" : "outline"} className="font-mono">{String(value)}</Badge>;
  const s = text(value);
  if (column.references) {
    const ref = column.references;
    return (
      <Link
        href={tableHref(ref.schema, ref.table, [{ column: ref.column, op: "eq", value: s }])}
        onClick={(e) => e.stopPropagation()}
        className="text-sky-600 hover:underline dark:text-sky-400"
        title={`Open ${ref.schema}.${ref.table} where ${ref.column} = ${s}`}
      >
        {s}
      </Link>
    );
  }
  return <span title={s.length > 60 ? s.slice(0, 2000) : undefined}>{s}</span>;
}

function RowSheet({
  row,
  table,
  onClose,
  onFilter,
}: {
  row: Record<string, unknown> | null;
  table?: DbTable;
  onClose: () => void;
  onFilter: (column: string, value: string) => void;
}) {
  const copy = (s: string) =>
    navigator.clipboard.writeText(s).then(
      () => toast.success("Copied to clipboard"),
      () => toast.error("Copy failed"),
    );
  return (
    <Sheet open={!!row} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl!">
        <SheetHeader>
          <SheetTitle>Row details</SheetTitle>
          <SheetDescription>
            {table && `${table.schema}.${table.name}`}
            {table?.primaryKey.length && row
              ? ` · ${table.primaryKey.map((k) => `${k} = ${text(row[k])}`).join(", ")}`
              : ""}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-3 px-4 pb-4">
          {row && (
            <Button variant="outline" size="sm" onClick={() => copy(JSON.stringify(row, null, 2))}>
              <Copy />
              Copy as JSON
            </Button>
          )}
          {row &&
            table?.columns.map((c) => {
              const v = row[c.name];
              const pretty = v !== null && typeof v === "object" ? JSON.stringify(v, null, 2) : text(v);
              return (
                <div key={c.name} className="space-y-1 border-b pb-3 last:border-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{c.name}</span>
                    <span className="text-xs text-muted-foreground">{c.type}</span>
                    {c.primaryKey && <Badge variant="outline">PK</Badge>}
                    <div className="ml-auto flex gap-1">
                      {v !== null && v !== undefined && (
                        <>
                          <Button variant="ghost" size="icon-xs" aria-label={`Copy ${c.name}`} onClick={() => copy(text(v))}>
                            <Copy />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Filter by ${c.name}`}
                            title="Filter rows by this value"
                            onClick={() => onFilter(c.name, text(v))}
                          >
                            <Filter />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                  {v === null || v === undefined ? (
                    <div className="font-mono text-xs text-muted-foreground/60 italic">NULL</div>
                  ) : (
                    <pre className="max-h-96 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-all whitespace-pre-wrap">
                      {pretty}
                    </pre>
                  )}
                </div>
              );
            })}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Structure({ table }: { table: DbTable }) {
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Columns</CardTitle>
          <CardDescription>{table.columns.length} columns</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">#</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Nullable</TableHead>
                <TableHead>Default</TableHead>
                <TableHead>Keys</TableHead>
                <TableHead>Comment</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.columns.map((c, i) => (
                <TableRow key={c.name}>
                  <TableCell className="text-muted-foreground tabular-nums">{i + 1}</TableCell>
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell className="font-mono text-xs">{c.type}</TableCell>
                  <TableCell className="text-xs">{c.nullable ? "Yes" : "No"}</TableCell>
                  <TableCell className="max-w-64 truncate font-mono text-xs" title={c.default ?? undefined}>
                    {c.default ?? "—"}
                  </TableCell>
                  <TableCell className="space-x-1 text-xs">
                    {c.primaryKey && <Badge variant="outline">PK</Badge>}
                    {c.unique && <Badge variant="outline">UNIQUE</Badge>}
                    {c.references && (
                      <Link
                        href={tableHref(c.references.schema, c.references.table)}
                        className="text-sky-600 hover:underline dark:text-sky-400"
                      >
                        → {c.references.schema}.{c.references.table}.{c.references.column}
                      </Link>
                    )}
                  </TableCell>
                  <TableCell className="max-w-64 truncate text-xs text-muted-foreground">{c.comment ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Indexes</CardTitle>
          <CardDescription>{table.indexes.length} indexes</CardDescription>
        </CardHeader>
        <CardContent>
          {table.indexes.length === 0 ? (
            <div className="text-sm text-muted-foreground">No indexes</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Definition</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {table.indexes.map((ix) => (
                  <TableRow key={ix.name}>
                    <TableCell className="font-medium">{ix.name}</TableCell>
                    <TableCell className="font-mono text-xs whitespace-normal">{ix.definition}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {table.foreignKeys.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Foreign keys</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Columns</TableHead>
                  <TableHead>References</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {table.foreignKeys.map((fk) => (
                  <TableRow key={fk.name}>
                    <TableCell className="font-medium">{fk.name}</TableCell>
                    <TableCell className="font-mono text-xs">{fk.columns.join(", ")}</TableCell>
                    <TableCell className="font-mono text-xs">
                      <Link
                        href={tableHref(fk.references.schema, fk.references.table)}
                        className="text-sky-600 hover:underline dark:text-sky-400"
                      >
                        {fk.references.schema}.{fk.references.table}
                      </Link>{" "}
                      ({fk.references.columns.join(", ")})
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
