"use client";

import { useState } from "react";
import { Clock3 } from "lucide-react";
import { useAccess } from "@/components/auth-gate";
import { ConfirmDialog, type ConfirmSpec } from "@/components/confirm-dialog";
import { QueryState } from "@/components/query-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, useApi } from "@/lib/client/api";
import { estimateBuildCompute, windows, type BuildWindow } from "@/lib/build-window";
import { dateTime, num } from "@/lib/format";

const endpoint = "/api/build-window";

function expires(until: number) {
  return until ? dateTime(new Date(until * 1000).toISOString()) : "Released";
}

export function BuildWindowPanel() {
  const { role, buildControl } = useAccess();
  const { data, error, isLoading, mutate } = useApi<BuildWindow>(buildControl ? endpoint : null, { refreshInterval: 30_000 });
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);
  if (!buildControl) return null;
  const report = data?.report;
  const compute = report && estimateBuildCompute(report);

  function request(minutes: number) {
    if (!data) return;
    const version = data.version;
    setConfirm({
      title: minutes ? `Request a ${minutes}-minute build window?` : "Release the Dashboard window?",
      description: minutes
        ? "This may start a billable Azure build node. The controller checks requests every five minutes. Wait for template-manager discovery before building."
        : "The controller waits for the CLI lease and active builds. This does not stop the pool immediately.",
      confirmText: minutes ? "Request window" : "Release",
      success: minutes ? "Request saved. Check controller status before submitting a build." : "Dashboard window released",
      action: async () => {
        try { await api(endpoint, { method: "POST", body: JSON.stringify({ version, minutes }) }); }
        finally { await mutate(); }
      },
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Clock3 className="size-4" /> Build window</CardTitle>
        <CardDescription>Only the build pool is managed here. CLI and Dashboard windows expire independently.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <QueryState error={error} data={data} loading={isLoading}>
          {data?.stale && <p role="status" className="text-sm text-amber-700 dark:text-amber-300">Waiting for a fresh controller report. New windows are disabled.</p>}
          {report && <>
            <dl className="grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-4">
              <div><dt className="text-muted-foreground">Last observation</dt><dd>{dateTime(new Date(report.observedAt * 1000).toISOString())}</dd></div>
              <div><dt className="text-muted-foreground">Pool / controller action</dt><dd>{report.power} · {report.action}</dd></div>
              <div><dt className="text-muted-foreground">Active builds</dt><dd>{num(report.activeBuilds)}</dd></div>
              <div><dt className="text-muted-foreground">Sampled compute · {report.month} UTC</dt><dd>
                {num(report.nodeSeconds / 3600, 2)} node-hours{compute != null && ` · $${num(compute, 2)}`}
              </dd></div>
              <div><dt className="text-muted-foreground">Dashboard expiry</dt><dd>{expires(data?.until ?? 0)}</dd></div>
              <div><dt className="text-muted-foreground">CLI expiry</dt><dd>{expires(report.cliUntil)}</dd></div>
            </dl>
            <p className="text-xs text-muted-foreground">{num(report.coveredSeconds / 3600, 1)} hours observed. Estimates exclude gaps, disks and network usage. Prices use the December 2026 eastus2 snapshot when available.</p>
          </>}
          {role === "Administrator" && <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">Start or extend:</span>
            {windows.map((m) => <Button size="sm" variant="outline" disabled={!!error || !data || data.stale} key={m} onClick={() => request(m)}>{m} min</Button>)}
            <Button size="sm" variant="secondary" disabled={!!error || !data?.until} onClick={() => request(0)}>Release</Button>
          </div>}
        </QueryState>
      </CardContent>
      <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />
    </Card>
  );
}
