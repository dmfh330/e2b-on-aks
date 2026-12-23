"use client";

import { useEffect, useState } from "react";
import useSWRInfinite from "swr/infinite";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { QueryState } from "@/components/query-state";
import { StatusBadge } from "@/components/status-badge";
import { api } from "@/lib/client/api";
import type { LogLevel, SandboxLogEntry } from "@/lib/types";

const PAGE = 100;

const LEVELS: { value: LogLevel; label: string }[] = [
  { value: "debug", label: "All levels" },
  { value: "info", label: "Info and above" },
  { value: "warn", label: "Warn and above" },
  { value: "error", label: "Error only" },
];

const time = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hour12: false,
  });

// Sandbox logs, newest first (GET /v2/sandboxes/{id}/logs, direction=backward).
// "Load older" continues from just before the oldest loaded entry; level and search filter on the server.
export function SandboxLogs({ sandboxID, live }: { sandboxID: string; live: boolean }) {
  const [level, setLevel] = useState<LogLevel>("debug");
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    const id = setTimeout(() => setSearch(input.trim()), 400);
    return () => clearTimeout(id);
  }, [input]);

  const { data, error, isLoading, isValidating, size, setSize, mutate } = useSWRInfinite<SandboxLogEntry[]>(
    (index, prev: SandboxLogEntry[] | null) => {
      if (prev && prev.length < PAGE) return null;
      const q = new URLSearchParams({ limit: String(PAGE), direction: "backward", level });
      if (search) q.set("search", search);
      const oldest = prev?.at(-1);
      if (index > 0 && oldest) q.set("cursor", String(new Date(oldest.timestamp).getTime() - 1));
      return `/api/sandboxes/${encodeURIComponent(sandboxID)}/logs?${q}`;
    },
    (path: string) => api<SandboxLogEntry[]>(path),
    { refreshInterval: live ? 10_000 : 0, revalidateFirstPage: true },
  );

  const logs = data?.flat() ?? [];
  const hasMore = !!data && (data.at(-1)?.length ?? 0) === PAGE;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Logs</CardTitle>
        <CardDescription>Sandbox and envd logs collected by Vector into ClickHouse, newest first</CardDescription>
        <CardAction>
          <Button variant="outline" size="icon-sm" onClick={() => mutate()} disabled={isValidating} aria-label="Refresh logs">
            <RefreshCw className={isValidating ? "animate-spin" : undefined} />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Select value={level} onValueChange={(v) => setLevel(v as LogLevel)}>
            <SelectTrigger size="sm" className="w-40" aria-label="Minimum level">
              <SelectValue>{(v: LogLevel) => LEVELS.find((l) => l.value === v)?.label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {LEVELS.map((l) => (
                <SelectItem key={l.value} value={l.value}>
                  {l.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Search messages (case-sensitive)"
            maxLength={256}
            className="h-8 w-full sm:w-72"
            aria-label="Search logs"
          />
        </div>
        <QueryState error={error} data={data} loading={isLoading} empty={logs.length === 0} emptyText="No logs match">
          <div className="max-h-[32rem] overflow-auto rounded-lg border font-mono text-xs">
            {logs.map((l, i) => (
              <div key={`${l.timestamp}-${i}`} className="grid gap-x-3 gap-y-1 border-b px-3 py-1.5 last:border-b-0 sm:grid-cols-[11rem_5rem_1fr]">
                <span className="text-muted-foreground tabular-nums">{time(l.timestamp)}</span>
                <span>
                  <StatusBadge status={l.level} />
                </span>
                <span className="min-w-0 break-words whitespace-pre-wrap">
                  {l.message}
                  {Object.keys(l.fields ?? {}).length > 0 && (
                    <span className="mt-0.5 block text-muted-foreground">
                      {Object.entries(l.fields)
                        .map(([k, v]) => `${k}=${v}`)
                        .join("  ")}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{logs.length} entries loaded</span>
            {hasMore && (
              <Button variant="outline" size="sm" onClick={() => setSize(size + 1)} disabled={isValidating}>
                Load older
              </Button>
            )}
          </div>
        </QueryState>
      </CardContent>
    </Card>
  );
}
