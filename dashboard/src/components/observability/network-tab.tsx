"use client";

import { Globe, Send, ShieldCheck, Timer } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { TimeSeriesChart } from "@/components/time-series-chart";
import { num } from "@/lib/format";
import type { ObsNetwork } from "@/lib/types";
import type { Filters } from "./filters";
import { groupColor, RankedBars, slot, TimeBarChart } from "./obs-charts";
import { useObs } from "./obs-ui";
import { duration } from "./obs-units";

const ms = (v: number) => duration(v / 1000);
const label = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "(none)");

// Firewall decisions on outbound sandbox connections (sandbox_egress) and lifecycle webhook deliveries
// (webhook_deliveries). Firewall visibility depends on audit ingestion.
export function NetworkTab({ f }: { f: Filters }) {
  const q = useObs<ObsNetwork>("network", { range: f.range, template: f.template, sandbox: f.sandbox });
  const d = q.data;
  const domain = d && ([d.start, d.end] as [number, number]);
  const decisions = (d?.decisions ?? []).map((k, i) => ({ key: k, label: label(k), color: groupColor(k, i) }));
  const statuses = (d?.statuses ?? []).map((k, i) => ({ key: k, label: label(k), color: groupColor(k, i) }));
  const lastLatency = d?.webhookLatency.at(-1);

  return (
    <QueryState error={q.error} data={q.data} loading={q.first}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Egress connections" icon={Globe} value={d && num(d.egressTotal)} hint="Outbound connections seen by the firewall" />
        <StatCard
          label="Destinations"
          icon={ShieldCheck}
          value={d && num(d.topDestinations.length)}
          hint={d && `${d.decisions.join(", ") || "No decisions"}`}
        />
        <StatCard label="Webhook deliveries" icon={Send} value={d && num(d.webhookTotal)} />
        <StatCard
          label="Webhook p95 latency"
          icon={Timer}
          value={d && (lastLatency ? ms(lastLatency.p95 ?? 0) : "—")}
          hint="Latest bucket"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <TimeBarChart
          title="Egress connections"
          description="Outbound sandbox connections per bucket, stacked by firewall decision"
          data={d?.egressSeries ?? []}
          series={decisions}
          domain={domain}
          stale={q.stale}
          emptyText="No egress audit records in this range. Check audit ingestion and retention."
        />
        <RankedBars
          title="Egress by protocol"
          data={d?.byProtocol ?? []}
          valueLabel="Connections"
          stale={q.stale}
          emptyText="No egress recorded"
        />
        <TimeBarChart
          title="Webhook deliveries"
          description="Deliveries per bucket, stacked by status"
          data={d?.webhookSeries ?? []}
          series={statuses}
          domain={domain}
          stale={q.stale}
          emptyText="No webhook deliveries (no lifecycle webhooks configured)"
        />
        <TimeSeriesChart
          title="Webhook latency"
          description="Delivery duration percentiles per bucket"
          data={d?.webhookLatency ?? []}
          series={[
            { key: "p50", label: "p50", color: slot(0) },
            { key: "p95", label: "p95", color: slot(1) },
            { key: "max", label: "Max", color: slot(2) },
          ]}
          format={ms}
          domain={domain}
          stale={q.stale}
          emptyText="No webhook deliveries"
        />
        <RankedBars
          title="Webhook event types"
          data={d?.byEventType ?? []}
          valueLabel="Deliveries"
          stale={q.stale}
          emptyText="No webhook deliveries"
        />
        <RankedBars
          title="Webhook errors"
          description="Failed deliveries by error class"
          data={d?.errorClasses ?? []}
          valueLabel="Failures"
          color="var(--status-critical)"
          stale={q.stale}
          emptyText="No failed deliveries"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Top destinations</CardTitle>
          <CardDescription>Outbound destinations by connection count (TLS server name when known, otherwise the IP)</CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState empty={!d?.topDestinations.length} emptyText="No egress recorded in this range">
            <div className="max-h-[28rem] overflow-auto">
              <Table>
                <TableHeader className="sticky top-0 bg-card">
                  <TableRow>
                    <TableHead>Destination</TableHead>
                    <TableHead className="text-right">Port</TableHead>
                    <TableHead>Protocol</TableHead>
                    <TableHead>Decision</TableHead>
                    <TableHead className="text-right">Connections</TableHead>
                    <TableHead className="text-right">Sandboxes</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d?.topDestinations.map((r, i) => (
                    <TableRow key={i}>
                      <TableCell className="font-mono text-xs">{r.destination}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{r.port}</TableCell>
                      <TableCell className="text-xs">{r.protocol}</TableCell>
                      <TableCell className="text-xs">{label(r.decision)}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{num(r.connections)}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{num(r.sandboxes)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </QueryState>
        </CardContent>
      </Card>
    </QueryState>
  );
}
