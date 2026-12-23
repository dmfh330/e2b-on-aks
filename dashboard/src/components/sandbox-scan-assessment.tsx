import { ALERT_CARD, ALERT_ROW, AlertBadge, SignalText } from "@/components/abuse-ui";
import { Card, CardContent } from "@/components/ui/card";
import { egressRules } from "@/lib/abuse-rules";
import { num, utcTime } from "@/lib/format";
import type { SandboxScanAssessment, ScanPattern } from "@/lib/types";

const { scanDistinctTargets: n, bucketSeconds } = egressRules;
export const scanRule = `Flag a sandbox that attempts connections to at least ${n} distinct public IPs on one port, or ${n} distinct ports on one public IP, in one fixed ${bucketSeconds / 60}-minute UTC window. Both allowed and blocked attempts count.`;
export const scanHighlight = ALERT_ROW;

/** Label of a scan assessment without a suspected pattern; a missing assessment means the audit could not be read. */
const AUDIT_UNAVAILABLE = "Audit unavailable";

function evidenceText(row: ScanPattern) {
  const targets = row.pattern === "hosts" ? `${num(row.distinctTargets)} public IPs on port ${row.target}`
    : `${num(row.distinctTargets)} ports on ${row.target}`;
  return `${targets} · ${num(row.allowed)} of ${num(row.attempts)} attempts allowed · Window starting ${utcTime(row.bucket)} UTC`;
}

export function SandboxScanBadge({ assessment }: { assessment?: SandboxScanAssessment }) {
  if (assessment?.status === "suspected") {
    return <AlertBadge title={evidenceText(assessment.evidence)}>Suspected scan</AlertBadge>;
  }
  const label = assessment?.status === "no-signal" ? "No scan pattern" : assessment?.status === "no-public-audit"
    ? "No public egress recorded" : AUDIT_UNAVAILABLE;
  return <SignalText>{label}</SignalText>;
}

export function SandboxScanNotice({ assessment }: { assessment: SandboxScanAssessment }) {
  const suspected = assessment.status === "suspected";
  return (
    <Card size="sm" className={suspected ? ALERT_CARD : undefined}>
      <CardContent className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Outbound scan detection · Last hour</span>
          <span role="status"><SandboxScanBadge assessment={assessment} /></span>
        </div>
        {suspected && <p className="font-medium">{evidenceText(assessment.evidence)}</p>}
        <p className="text-xs text-muted-foreground">Review rule: {scanRule} Authorized inventory or CI jobs can match this pattern.</p>
      </CardContent>
    </Card>
  );
}
