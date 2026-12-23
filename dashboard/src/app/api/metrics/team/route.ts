import { teamId, teamMetricMax, teamMetrics } from "@/lib/server/e2b";
import { handle } from "@/lib/server/http";
import { parseRange } from "@/lib/server/range";
import type { TeamMetrics } from "@/lib/types";

// Team-level time series (GET /teams/{teamID}/metrics) plus the range peaks (GET /teams/{teamID}/metrics/max).
export const GET = handle(async (req): Promise<TeamMetrics> => {
  const { range, start, end } = parseRange(new URL(req.url).searchParams.get("range"));
  const [teamID, series, peakConcurrent, peakStartRate] = await Promise.all([
    teamId(),
    teamMetrics(start, end),
    teamMetricMax("concurrent_sandboxes", start, end),
    teamMetricMax("sandbox_start_rate", start, end),
  ]);
  return { teamID, range, start, end, series, peakConcurrent, peakStartRate };
});
