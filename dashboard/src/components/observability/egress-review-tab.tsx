"use client";

import Link from "next/link";
import { ALERT_BANNER } from "@/components/abuse-ui";
import { QueryState } from "@/components/query-state";
import { SandboxScanBadge, scanHighlight, scanRule } from "@/components/sandbox-scan-assessment";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { egressRules } from "@/lib/abuse-rules";
import { num, utcTime as utc } from "@/lib/format";
import type { EgressReview } from "@/lib/types";
import type { Filters } from "./filters";
import { useObs } from "./obs-ui";
import { pct } from "./obs-units";

type ReviewFilters = Pick<Filters, "destination" | "start" | "end">;

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const count = (n: number) => COUNT_WORDS[n] ?? num(n);
const siteRule = `Review: in each of ${count(egressRules.siteConsecutiveBuckets)} consecutive full ${egressRules.bucketSeconds / 60}-minute buckets, a team had at least ${num(egressRules.siteMinAllowed)} allowed verdicts from at least ${count(egressRules.siteMinSandboxes)} sandboxes and at least ${num(egressRules.siteMinShare * 100)}% of the site’s allowed verdicts.`;

function utcInput(unix: string) {
  const date = new Date(Number(unix) * 1000);
  return unix && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16) : "";
}

function Header({ labels }: { labels: string[] }) {
  return <TableHeader><TableRow>{labels.map((label) => <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader>;
}

function SandboxLink({ id }: { id: string }) {
  return <Link className="font-mono text-xs underline" href={`/sandboxes/${encodeURIComponent(id)}`}>{id}</Link>;
}

function TeamCell({ team }: { team: string }) {
  return <TableCell className="font-mono text-xs">{team}</TableCell>;
}

function Verdicts({ allowed, attempts }: { allowed: number; attempts: number }) {
  return <TableCell>{num(allowed)} / {num(attempts)}</TableCell>;
}

function SitesTable({ sites, select }: { sites: EgressReview["sites"]; select: (site: string) => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Site concentration by team</CardTitle>
        <CardDescription>{siteRule} Top 50 team–destination pairs; select a destination to see sandbox evidence.</CardDescription>
      </CardHeader>
      <CardContent><Table>
        <Header labels={["Destination", "Team ID", "Signal", "Sandboxes", "Allowed / all verdicts", "Site share (window)", "First seen (UTC)", "Last seen (UTC)"]} />
        <TableBody>{sites.map((r) => (
          <TableRow key={`${r.site}/${r.team}`}>
            <TableCell><button className="cursor-pointer underline" onClick={() => select(r.site)}>{r.site}</button></TableCell>
            <TeamCell team={r.team} />
            <TableCell>{r.reviewAt ? <><Badge variant="outline">Review</Badge><div className="text-xs text-muted-foreground">{utc(r.reviewAt)} UTC</div></> : "—"}</TableCell>
            <TableCell>{num(r.sandboxes)}</TableCell>
            <Verdicts allowed={r.allowed} attempts={r.attempts} />
            <TableCell>{r.siteAllowed ? pct(100 * r.allowed / r.siteAllowed) : "—"}</TableCell>
            <TableCell>{utc(r.first)}</TableCell>
            <TableCell>{utc(r.last)}</TableCell>
          </TableRow>
        ))}</TableBody>
      </Table></CardContent>
    </Card>
  );
}

function DestinationSandboxesTable({ sandboxes }: { sandboxes: EgressReview["sandboxes"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sandboxes for this destination</CardTitle>
        <CardDescription>Top 100 contributors ranked by allowed verdicts. Scan detection considers all public destinations for each sandbox in the selected window.</CardDescription>
      </CardHeader>
      <CardContent><Table>
        <Header labels={["Sandbox ID", "Team ID", "Scan detection", "Allowed / all verdicts", "First seen (UTC)", "Last seen (UTC)"]} />
        <TableBody>{sandboxes.map((r) => (
          <TableRow key={`${r.team}/${r.sandbox}`} className={r.scanAssessment?.status === "suspected" ? scanHighlight : undefined}>
            <TableCell><SandboxLink id={r.sandbox} /></TableCell>
            <TeamCell team={r.team} />
            <TableCell><SandboxScanBadge assessment={r.scanAssessment} /></TableCell>
            <Verdicts allowed={r.allowed} attempts={r.attempts} />
            <TableCell>{utc(r.first)}</TableCell>
            <TableCell>{utc(r.last)}</TableCell>
          </TableRow>
        ))}</TableBody>
      </Table></CardContent>
    </Card>
  );
}

function ScanSweepsTable({ sweeps }: { sweeps: EgressReview["sweeps"] }) {
  return (
    <Card id="scan-evidence">
      <CardHeader>
        <CardTitle>Possible outbound scans</CardTitle>
        <CardDescription>Top 50 patterns. {scanRule} Verify the workload before taking action.</CardDescription>
      </CardHeader>
      <CardContent><QueryState empty={!sweeps.length} emptyText="No fan-out pattern met the review threshold in the recorded traffic.">
        <Table>
          <Header labels={["Bucket start (UTC)", "Sandbox ID", "Team ID", "Signal", "Target", "Distinct targets", "Allowed / all verdicts"]} />
          <TableBody>{sweeps.map((r) => (
            <TableRow key={`${r.bucket}/${r.team}/${r.sandbox}/${r.pattern}/${r.target}`} className={scanHighlight}>
              <TableCell>{utc(r.bucket)}</TableCell>
              <TableCell><SandboxLink id={r.sandbox} /></TableCell>
              <TeamCell team={r.team} />
              <TableCell><SandboxScanBadge assessment={{ status: "suspected", evidence: r }} /></TableCell>
              <TableCell>{r.pattern === "hosts" ? `Port ${r.target}` : r.target}</TableCell>
              <TableCell>{num(r.distinctTargets)} {r.pattern === "hosts" ? "IPs" : "ports"}</TableCell>
              <Verdicts allowed={r.allowed} attempts={r.attempts} />
            </TableRow>
          ))}</TableBody>
        </Table>
      </QueryState></CardContent>
    </Card>
  );
}

export function EgressReviewTab({ f, set }: { f: Filters; set: (patch: Partial<ReviewFilters>) => void }) {
  const params = { range: f.range, destination: f.destination, start: f.start, end: f.end };
  // Multi-day scans are heavy; refresh them every 5 minutes instead of every minute.
  const refreshMs = f.start ? 0 : f.range === "7d" || f.range === "30d" ? 300_000 : 60_000;
  const q = useObs<EgressReview>("egress-review", params, refreshMs);
  const d = q.data;

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Investigate outbound traffic</CardTitle>
          <CardDescription>Review scan signals from sandbox abuse monitoring or investigate a reported destination across teams and nodes. Enter an exact hostname or IP to narrow the results. Set both UTC times for a historical window, or leave them blank to use the selected range.</CardDescription>
        </CardHeader>
        <CardContent>
          <form key={JSON.stringify(params)} className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const epoch = (key: string) => form.get(key) ? String(Date.parse(`${form.get(key)}Z`) / 1000) : "";
            set({ destination: String(form.get("destination") ?? "").trim(), start: epoch("start"), end: epoch("end") });
          }}>
            <label className="grid gap-1 text-sm">Destination
              <Input name="destination" defaultValue={f.destination} maxLength={254} placeholder="All destinations" />
            </label>
            <label className="grid gap-1 text-sm">From (UTC)
              <Input name="start" type="datetime-local" defaultValue={utcInput(f.start)} />
            </label>
            <label className="grid gap-1 text-sm">Until (UTC, exclusive)
              <Input name="end" type="datetime-local" defaultValue={utcInput(f.end)} />
            </label>
            <Button type="submit" size="sm">Apply</Button>
          </form>
        </CardContent>
      </Card>
      <QueryState loading={q.isLoading} error={q.error} data={q.data}>
        {d && <>
          <p className="text-sm text-muted-foreground">
            {utc(d.start)} – {utc(d.end)} UTC. Counts are audited firewall verdicts, not HTTP requests or successful connections.
            Hostname searches require a recorded server name. Coverage may be partial.
          </p>
          {d.sweeps.length > 0 && <p role="status" className={ALERT_BANNER}>
            Suspected outbound scanning in the selected window. <a href="#scan-evidence" className="underline">View sandbox evidence</a>
          </p>}
          <QueryState empty={!d.hasAudit || !d.sites.length} emptyText={d.hasAudit
            ? "Egress audit records exist in this window, but none match this destination."
            : "No egress audit records in this window. Check audit ingestion and retention; this does not mean there was no outbound traffic."}>
            <SitesTable sites={d.sites} select={(destination) => set({ destination })} />
            {f.destination ? <DestinationSandboxesTable sandboxes={d.sandboxes} /> : <ScanSweepsTable sweeps={d.sweeps} />}
          </QueryState>
        </>}
      </QueryState>
    </>
  );
}
