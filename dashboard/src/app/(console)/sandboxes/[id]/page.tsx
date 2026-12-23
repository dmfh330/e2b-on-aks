"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { SandboxLogs } from "@/components/sandbox-logs";
import { SandboxMiningNotice } from "@/components/sandbox-mining-assessment";
import { SandboxScanNotice } from "@/components/sandbox-scan-assessment";
import { StatusBadge } from "@/components/status-badge";
import { TimeSeriesChart, type TimePoint } from "@/components/time-series-chart";
import { useApi } from "@/lib/client/api";
import { bytes, dateTime, num, relative } from "@/lib/format";
import { withGaps } from "@/lib/series";
import type { SandboxDetail, SandboxDiskIO, SandboxMetric, SandboxNetworkIO } from "@/lib/types";

const REFRESH_SECONDS = 5;

export default function SandboxPage() {
  const { id } = useParams<{ id: string }>();
  const path = `/api/sandboxes/${encodeURIComponent(id)}`;
  const detail = useApi<{ sandbox: SandboxDetail | null }>(path);
  const sandbox = detail.data?.sandbox;
  const live = sandbox?.state === "running";
  const refreshInterval = live ? REFRESH_SECONDS * 1_000 : 0;
  // Without a range the API returns the sandbox's whole lifetime.
  const metrics = useApi<SandboxMetric[]>(`${path}/metrics`, { refreshInterval });
  const diskIO = useApi<SandboxDiskIO>(`${path}/disk-io`, { refreshInterval });
  const networkIO = useApi<SandboxNetworkIO>(`${path}/network-io`, { refreshInterval });
  const last = metrics.data?.at(-1);
  const io = diskIO.data;
  const network = networkIO.data;
  // Resource samples and host-side I/O have different intervals: each chart plots only its own points on a shared axis.
  const resourcePoints: TimePoint[] = useMemo(
    () =>
      withGaps(
        (metrics.data ?? [])
          .map((sample) => ({
            t: sample.timestampUnix,
            cpu: sample.cpuUsedPct,
            memUsed: sample.memUsed,
            memCache: sample.memCache,
            diskUsed: sample.diskUsed,
          }))
          .sort((a, b) => a.t - b.t),
      ),
    [metrics.data],
  );
  const diskPoints: TimePoint[] = io?.points ?? [];
  const networkPoints: TimePoint[] = network?.points ?? [];
  const times = [resourcePoints, diskPoints, networkPoints].flatMap((p) => (p.length ? [p[0].t, p[p.length - 1].t] : []));
  const domain: [number, number] | undefined = times.length ? [Math.min(...times), Math.max(...times)] : undefined;
  const chartOptions = { syncId: `sandbox-metrics-${id}`, showSeconds: true, domain };

  return (
    <>
      <PageHeader
        title={`Sandbox ${id}`}
        description={
          detail.data &&
          (sandbox
            ? `${sandbox.alias ?? sandbox.templateID} · ${sandbox.cpuCount} vCPU · ${sandbox.memoryMB} MiB`
            : "This sandbox no longer exists; its metrics and logs remain while ClickHouse retains them")
        }
        actions={
          <Button variant="outline" size="sm" render={<Link href="/sandboxes" />} nativeButton={false}>
            <ArrowLeft />
            Sandboxes
          </Button>
        }
      />

      {sandbox && (
        <section aria-labelledby="abuse-monitoring" className="space-y-3">
          <h2 id="abuse-monitoring" className="text-base font-semibold">Abuse monitoring</h2>
          <SandboxMiningNotice assessment={sandbox.miningAssessment} />
          {sandbox.scanAssessment && <SandboxScanNotice assessment={sandbox.scanAssessment} />}
        </section>
      )}

      <QueryState error={detail.error} data={detail.data} loading={detail.isLoading}>
        <Card size="sm">
          <CardContent>
            <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Status">
                <StatusBadge status={sandbox?.state ?? "ended"} />
              </Field>
              <Field label="Template">
                <span className="font-mono text-xs">{sandbox ? (sandbox.alias ?? sandbox.templateID) : "—"}</span>
              </Field>
              <Field label="Node">
                <span className="font-mono text-xs">{sandbox?.nodeID ?? "—"}</span>
              </Field>
              <Field label="envd">{sandbox?.envdVersion ?? "—"}</Field>
              <Field label="Started">
                <span title={dateTime(sandbox?.startedAt)}>{relative(sandbox?.startedAt)}</span>
              </Field>
              <Field label="Expires">
                <span title={dateTime(sandbox?.endAt)}>{relative(sandbox?.endAt)}</span>
              </Field>
              <Field label="Disk size">{sandbox ? `${num(sandbox.diskSizeMB)} MiB` : "—"}</Field>
              <Field label="Metadata">
                <span className="font-mono text-xs break-all">
                  {sandbox?.metadata && Object.keys(sandbox.metadata).length
                    ? Object.entries(sandbox.metadata)
                        .map(([k, v]) => `${k}=${v}`)
                        .join(", ")
                    : "—"}
                </span>
              </Field>
            </dl>
          </CardContent>
        </Card>
      </QueryState>

      <QueryState error={metrics.error} data={metrics.data} loading={metrics.isLoading}>
        <div className="grid gap-4 lg:grid-cols-3">
          <TimeSeriesChart
            {...chartOptions}
            title="CPU usage"
            description={last ? `${last.cpuCount} vCPU` : "Share of the sandbox's vCPUs"}
            data={resourcePoints}
            series={[{ key: "cpu", label: "CPU usage", color: "var(--chart-1)" }]}
            format={(v) => `${num(v, 1)}%`}
            yMax={100}
            emptyText="No samples yet"
          />
          <TimeSeriesChart
            {...chartOptions}
            title="Memory"
            description={last && `${bytes(last.memUsed)} of ${bytes(last.memTotal)} used`}
            data={resourcePoints}
            series={[
              { key: "memUsed", label: "Used", color: "var(--chart-1)" },
              { key: "memCache", label: "Cache", color: "var(--chart-2)" },
            ]}
            format={bytes}
            binary
            reference={last && { value: last.memTotal, label: "Total" }}
            emptyText="No samples yet"
          />
          <TimeSeriesChart
            {...chartOptions}
            title="Disk"
            description={last && `${bytes(last.diskUsed)} of ${bytes(last.diskTotal)} used`}
            data={resourcePoints}
            series={[{ key: "diskUsed", label: "Disk used", color: "var(--chart-1)" }]}
            format={bytes}
            binary
            reference={last && { value: last.diskTotal, label: "Total" }}
            emptyText="No samples yet"
          />
        </div>
      </QueryState>

      <div className="grid gap-4 lg:grid-cols-3">
        <QueryState error={diskIO.error} data={diskIO.data} loading={diskIO.isLoading}>
          <TimeSeriesChart
            {...chartOptions}
            title="Disk throughput"
            description={
              io?.enabled === false
                ? "ClickHouse is not configured"
                : io?.step ? `Host-side · ${io.step}s windows · ${bytes(io.totals.readBytes)} read · ${bytes(io.totals.writeBytes)} written` : undefined
            }
            data={diskPoints}
            series={[
              { key: "readBps", label: "Read", color: "var(--chart-1)" },
              { key: "writeBps", label: "Write", color: "var(--chart-2)" },
            ]}
            format={(v) => `${bytes(v)}/s`}
            binary
            emptyText="No host-side disk samples"
          />
          <TimeSeriesChart
            {...chartOptions}
            title="Disk operations"
            description={
              io?.enabled === false
                ? "ClickHouse is not configured"
                : io?.step ? `Host-side · ${io.step}s windows · ${num(io.totals.readOps)} reads · ${num(io.totals.writeOps)} writes` : undefined
            }
            data={diskPoints}
            series={[
              { key: "readOps", label: "Reads", color: "var(--chart-1)" },
              { key: "writeOps", label: "Writes", color: "var(--chart-2)" },
            ]}
            format={(v) => `${num(v, 1)}/s`}
            emptyText="No host-side disk samples"
          />
        </QueryState>
        <QueryState error={networkIO.error} data={networkIO.data} loading={networkIO.isLoading}>
          <TimeSeriesChart
            {...chartOptions}
            title="Network throughput"
            description={network?.enabled === false ? "ClickHouse is not configured" : network?.step ?
              `Sandbox uplink · ${network.step}s windows · ${bytes(network.totals.rxBytes)} received · ${bytes(network.totals.txBytes)} sent` : undefined}
            data={networkPoints}
            series={[
              { key: "rxBps", label: "Received", color: "var(--chart-1)" },
              { key: "txBps", label: "Sent", color: "var(--chart-2)" },
            ]}
            format={(v) => `${bytes(v)}/s`}
            binary
            emptyText="No network samples"
          />
        </QueryState>
      </div>

      <SandboxLogs sandboxID={id} live={live} />
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
