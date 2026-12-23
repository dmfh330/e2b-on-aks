import {
  ALERT_CARD, ALERT_ROW, ALERT_TEXT, AlertBadge, SignalText, WATCH_CARD, WATCH_ROW, WatchBadge,
} from "@/components/abuse-ui";
import { SandboxMiningInfo } from "@/components/sandbox-mining-info";
import { Card, CardContent } from "@/components/ui/card";
import { earlyMiningCheck, miningScoreConfig } from "@/lib/abuse-rules";
import { bytes, dateTime, lastPeriod, num } from "@/lib/format";
import type { SandboxMiningAssessment } from "@/lib/types";
import { cn } from "@/lib/utils";

const LABELS = {
  "insufficient-data": "Collecting telemetry",
  "unavailable": "Telemetry unavailable",
  "not-running": "Not running",
  "no-signal": "No signal detected",
};

export function SandboxMiningBadge({ assessment }: { assessment?: SandboxMiningAssessment }) {
  // A missing assessment could not be computed: show the same label as a failed one, like the scan badge does.
  if (!assessment) return <SignalText>{LABELS.unavailable}</SignalText>;
  if (assessment.score?.level === "review") return <AlertBadge>Review · {assessment.score.value}/100</AlertBadge>;
  if (assessment.status === "suspected") {
    return (
      <AlertBadge>
        Suspected mining
        {assessment.score?.level === "watch" && ` · Watch ${assessment.score.value}/100`}
      </AlertBadge>
    );
  }
  if (assessment.score?.level === "watch") return <WatchBadge>Watch · {assessment.score.value}/100</WatchBadge>;
  if (assessment.score) return <SignalText>Low · {assessment.score.value}/100</SignalText>;
  return <SignalText>{LABELS[assessment.status]}</SignalText>;
}

export function SandboxMiningNotice({ assessment }: { assessment?: SandboxMiningAssessment }) {
  if (!assessment || assessment.status === "not-running") return null;
  const score = assessment.score;
  const alert = hasMiningAlert(assessment);
  const tone = alert ? ALERT_CARD : score?.level === "watch" ? WATCH_CARD : undefined;

  return (
    <Card className={tone} size="sm">
      <CardContent className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <div className={cn("flex items-center gap-1 font-medium", alert && ALERT_TEXT)}>
            Mining detection
            <SandboxMiningInfo />
          </div>
          <div role="status" className="flex items-center">
            <SandboxMiningBadge assessment={assessment} />
          </div>
        </div>
        {assessment.status === "insufficient-data" && (
          <p className="text-xs text-muted-foreground">
            The early check uses the last {earlyMiningCheck.windowSeconds} seconds of telemetry. Missing or delayed samples can take longer.
          </p>
        )}
        {score && (
          <p className="text-xs text-muted-foreground">
            {capitalize(lastPeriod(miningScoreConfig.windowMinutes))}: {score.observedMinutes} observed minutes · Median CPU: {num(score.cpuMedian, 1)}% · CPU CV: {num(score.cpuCv, 3)}
            {" · Disk P90: "}{score.diskP90Bytes === null ? "—" : `${bytes(score.diskP90Bytes)}/min`}
            {" · Network P90: "}{score.networkP90Bytes === null ? "—" : `${bytes(score.networkP90Bytes)}/min`}
            {" · Active network: "}{score.networkActiveShare === null ? "—" : `${num(score.networkActiveShare * 100, 1)}%`}
            {` (${score.networkMinutes} observed min) · Busy minutes in the ${lastPeriod(miningScoreConfig.persistenceMinutes)}: ${score.busyMinutes}`}
          </p>
        )}
        {assessment.status === "suspected" && (
          <p className="text-xs text-muted-foreground">
            Early signal ({assessment.windowSeconds}s): {num(assessment.cpuAvgPct, 1)}% average CPU
            {" · Memory variation: "}{bytes(assessment.memoryVariationBytes)}
            {" · Disk usage variation: "}{bytes(assessment.diskVariationBytes)}
            {" · Disk I/O: "}{bytes(assessment.diskBps)}/s · {num(assessment.diskOpsPerSecond, 1)} IOPS
            {" · Latest evidence: "}{dateTime(new Date(assessment.observedAt * 1000).toISOString())}
          </p>
        )}
        {(score || assessment.status === "suspected") && (
          <p className="text-xs text-muted-foreground">Resource patterns alone cannot confirm mining or identify a mining pool.</p>
        )}
      </CardContent>
    </Card>
  );
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function hasMiningAlert(assessment?: SandboxMiningAssessment) {
  return assessment?.status === "suspected" || assessment?.score?.level === "review";
}

export function miningRowHighlight(assessment?: SandboxMiningAssessment) {
  if (hasMiningAlert(assessment)) return ALERT_ROW;
  if (assessment?.score?.level === "watch") return WATCH_ROW;
}
