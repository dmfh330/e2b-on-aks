"use client";

import { Button } from "@/components/ui/button";
import { METRIC_RANGES, type MetricRange } from "@/lib/types";

const LABELS: Record<MetricRange, string> = {
  "1h": "1H",
  "6h": "6H",
  "24h": "24H",
  "7d": "7D",
  "30d": "30D",
};

/** Time range presets ending now (segmented control). */
export function RangePicker({ value, onChange }: { value: MetricRange; onChange: (r: MetricRange) => void }) {
  return (
    <div className="inline-flex rounded-lg border p-0.5" role="group" aria-label="Time range">
      {METRIC_RANGES.map((r) => (
        <Button
          key={r}
          variant={r === value ? "secondary" : "ghost"}
          size="sm"
          className="h-7 px-2.5 text-xs"
          aria-pressed={r === value}
          title={`Last ${r}`}
          onClick={() => onChange(r)}
        >
          {LABELS[r]}
        </Button>
      ))}
    </div>
  );
}
