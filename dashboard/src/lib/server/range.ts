import "server-only";
import { METRIC_RANGES, type MetricRange } from "@/lib/types";
import { badRequest } from "./http";

const SECONDS: Record<MetricRange, number> = { "1h": 3600, "6h": 6 * 3600, "24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400 };

/** Parses ?range= into unix-second bounds ending now; defaults to `fallback`. */
export function parseRange(value: string | null, fallback: MetricRange = "24h") {
  const range = (value ?? fallback) as MetricRange;
  if (!METRIC_RANGES.includes(range)) {
    throw badRequest(`range must be one of ${METRIC_RANGES.join(", ")}`);
  }
  const end = Math.floor(Date.now() / 1000);
  return { range, start: end - SECONDS[range], end };
}
