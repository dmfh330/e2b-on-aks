"use client";

import Link from "next/link";
import { Cpu, Layers, MemoryStick, Server } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QueryState } from "@/components/query-state";
import { StatCard } from "@/components/stat-card";
import { TimeSeriesChart } from "@/components/time-series-chart";
import { UsageBar } from "@/components/usage-bar";
import { bytes, num } from "@/lib/format";
import type { ObsHost, ObsOptions } from "@/lib/types";
import type { Filters } from "./filters";
import { RankedBars, slot } from "./obs-charts";
import { useObs } from "./obs-ui";
import { cores } from "./obs-units";

// Host-side accounting of every Firecracker VM (table sandbox_host_stats, written by the orchestrators): cgroup CPU
// time and memory of the VM's cgroup, and the Firecracker process RSS / VMS. Build VMs of the template manager are
// included with type "build". CPU is cores busy (cgroup CPU time / interval), summed over VMs.
export function HostTab({ f, opts }: { f: Filters; opts?: ObsOptions }) {
  const q = useObs<ObsHost>("host", { range: f.range, template: f.template, sandbox: f.sandbox, type: f.type });
  const d = q.data;
  const s = d?.series ?? [];
  const domain = d && ([d.start, d.end] as [number, number]);
  const peak = (k: string) => Math.max(0, ...s.map((p) => p[k] ?? 0));
  const tpl = new Map((opts?.templates ?? []).map((t) => [t.key, t.label ?? t.key]));

  return (
    <QueryState error={q.error} data={q.data} loading={q.first}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Peak VMs" icon={Layers} value={d && num(peak("sandboxes"))} hint="VMs reporting in one bucket" />
        <StatCard
          label="Peak host CPU"
          icon={Cpu}
          value={d && cores(Math.max(0, ...s.map((p) => (p.cpuUser ?? 0) + (p.cpuSystem ?? 0))))}
          hint="User + system, summed over VMs"
        />
        <StatCard label="Peak cgroup memory" icon={MemoryStick} value={d && bytes(peak("memUsage"))} hint="Summed over VMs" />
        <StatCard label="Peak vCPUs allocated" icon={Server} value={d && num(peak("vcpuAlloc"))} hint={d && `${bytes(peak("memAlloc"))} memory allocated`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <TimeSeriesChart
          title="Host CPU"
          description="cgroup CPU time per interval (user and system), cores summed over VMs"
          data={s}
          series={[
            { key: "cpuUser", label: "User", color: slot(0) },
            { key: "cpuSystem", label: "System", color: slot(1) },
          ]}
          format={cores}
          domain={domain}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="Busiest VM CPU"
          description="Highest user + system CPU of a single VM in each bucket"
          data={s}
          series={[{ key: "cpuMax", label: "Busiest VM", color: slot(0) }]}
          format={cores}
          domain={domain}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="Memory: allocated vs used"
          description="Guest memory allocated, cgroup memory usage and Firecracker RSS, summed over VMs"
          data={s}
          series={[
            { key: "memAlloc", label: "Allocated", color: slot(0) },
            { key: "memUsage", label: "cgroup usage", color: slot(1) },
            { key: "fcRss", label: "Firecracker RSS", color: slot(2) },
          ]}
          format={bytes}
          binary
          domain={domain}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="cgroup memory peak"
          description="memory.peak of the VM cgroups, summed over VMs"
          data={s}
          series={[{ key: "memPeak", label: "Peak", color: slot(0) }]}
          format={bytes}
          binary
          domain={domain}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="Firecracker virtual memory"
          description="VMS of the Firecracker processes, summed (address space, not resident memory)"
          data={s}
          series={[{ key: "fcVms", label: "VMS", color: slot(0) }]}
          format={bytes}
          binary
          domain={domain}
          stale={q.stale}
        />
        <TimeSeriesChart
          title="vCPUs allocated and VMs"
          description="vCPUs configured for the reporting VMs, and the number of VMs"
          data={s}
          series={[
            { key: "vcpuAlloc", label: "vCPUs", color: slot(0) },
            { key: "sandboxes", label: "VMs", color: slot(1) },
          ]}
          format={(v) => num(v, 1)}
          domain={domain}
          step
          stale={q.stale}
        />
        <RankedBars
          title="VMs by type"
          description="sandbox = user sandboxes, build = template builds"
          data={d?.byType ?? []}
          valueLabel="VMs"
          stale={q.stale}
          emptyText="No VMs reported"
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>VMs</CardTitle>
          <CardDescription>Per-VM host usage over the range, most recent first (up to 100)</CardDescription>
        </CardHeader>
        <CardContent>
          <QueryState empty={!d?.top.length} emptyText="No host stats in this range">
            <div className="max-h-[28rem] overflow-auto">
              <Table>
                <TableHeader className="sticky top-0 bg-card">
                  <TableRow>
                    <TableHead>Sandbox ID</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Template</TableHead>
                    <TableHead className="text-right">Size</TableHead>
                    <TableHead>Avg CPU</TableHead>
                    <TableHead className="text-right">Peak CPU</TableHead>
                    <TableHead>Memory peak</TableHead>
                    <TableHead className="text-right">Max RSS</TableHead>
                    <TableHead className="text-right">Samples</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d?.top.map((r) => (
                    <TableRow key={r.sandboxID}>
                      <TableCell className="font-mono text-xs">
                        {r.type === "sandbox" ? (
                          <Link href={`/sandboxes/${encodeURIComponent(r.sandboxID)}`} className="underline-offset-4 hover:underline">
                            {r.sandboxID}
                          </Link>
                        ) : (
                          r.sandboxID
                        )}
                      </TableCell>
                      <TableCell className="text-xs">{r.type}</TableCell>
                      <TableCell className="text-xs">{tpl.get(r.templateID) ?? (r.templateID || "—")}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {r.vcpu} vCPU · {num(r.memoryMB)} MiB
                      </TableCell>
                      <TableCell>
                        <UsageBar used={r.cpuAvg} total={r.vcpu || 1} label={cores(r.cpuAvg)} />
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{cores(r.cpuMax)}</TableCell>
                      <TableCell>
                        <UsageBar used={r.memPeak} total={r.memoryMB * 1048576} label={bytes(r.memPeak)} />
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{bytes(r.rssMax)}</TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">{num(r.samples)}</TableCell>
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
