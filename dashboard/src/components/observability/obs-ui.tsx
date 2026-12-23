"use client";

import { Database } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useApi } from "@/lib/client/api";
import { cn } from "@/lib/utils";

// Building blocks shared by the Observability tabs: the data hook, filter selects and small states.
// Value formatting lives in obs-units.ts and the chart cards in obs-charts.tsx.

/** Fetches /api/observability/{section}; previous data stays visible (dimmed) while a new filter loads. `params` null skips the request. */
export function useObs<T>(section: string, params: Record<string, string | undefined> | null, refresh = 30_000) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v) q.set(k, v);
  const res = useApi<T>(params ? `/api/observability/${section}?${q}` : null, { keepPreviousData: true, refreshInterval: refresh });
  return { ...res, stale: res.isLoading && res.data !== undefined, first: res.isLoading && res.data === undefined };
}

// ---- Filters ----

export type Option = { value: string; label?: string; hint?: string };

/** One dimension filter; '' is "all". Long option lists scroll inside the popup. */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
  allLabel,
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Option[];
  allLabel: string;
  className?: string;
}) {
  const ALL = "__all__";
  const items = options.some((o) => o.value === value) || !value ? options : [{ value }, ...options];
  return (
    <Select value={value || ALL} onValueChange={(v) => onChange(v === ALL || v === null ? "" : (v as string))}>
      <SelectTrigger size="sm" className={cn("min-w-36 max-w-64", className)} aria-label={label}>
        <SelectValue>
          {(v: string) => (
            <span className="truncate">
              <span className="text-muted-foreground">{label}: </span>
              {v === ALL ? allLabel : (items.find((o) => o.value === v)?.label ?? v)}
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent className="max-h-80">
        <SelectItem value={ALL}>{allLabel}</SelectItem>
        {items.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            <span className="truncate">{o.label ?? o.value}</span>
            {o.hint && <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">{o.hint}</span>}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ---- States ----

export function NotConfigured() {
  return (
    <div className="flex gap-3 rounded-lg border bg-muted/40 p-4 text-sm text-muted-foreground">
      <Database className="mt-0.5 size-4 shrink-0" />
      <div className="space-y-1">
        <p className="font-medium text-foreground">ClickHouse is not connected</p>
        <p>
          This tab reads the E2B ClickHouse tables directly. Set <code>CLICKHOUSE_URL</code>, <code>CLICKHOUSE_USER</code> and{" "}
          <code>CLICKHOUSE_PASSWORD</code> (the read-only <code>dashboard</code> user behind the ClickHouse internal load
          balancer); the Terraform dashboard stage sets them automatically.
        </p>
      </div>
    </div>
  );
}

/** Small "label: value" line used under stat tiles and in sheets. */
export function KeyValue({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right font-mono tabular-nums">{children}</span>
    </div>
  );
}
