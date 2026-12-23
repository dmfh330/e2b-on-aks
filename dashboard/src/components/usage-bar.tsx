import { Progress } from "@/components/ui/progress";
import { percent } from "@/lib/format";

/** Resource usage bar: a text line on top, a progress bar below. */
export function UsageBar({ used, total, label }: { used: number; total: number; label: React.ReactNode }) {
  return (
    <div className="min-w-32 space-y-1">
      <div className="flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
        <span>{label}</span>
        <span>{percent(used, total)}%</span>
      </div>
      <Progress value={percent(used, total)} />
    </div>
  );
}
