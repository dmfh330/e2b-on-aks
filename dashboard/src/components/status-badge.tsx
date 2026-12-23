import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

type Tone = "ok" | "warn" | "bad" | "idle";

// Status value → color. Unlisted values use the neutral color.
const TONES: Record<string, Tone> = {
  ready: "ok",
  running: "ok",
  succeeded: "ok",
  healthy: "ok",
  paused: "idle",
  standby: "idle",
  stopped: "idle",
  ended: "idle",
  waiting: "idle",
  draining: "warn",
  connecting: "warn",
  building: "warn",
  updating: "warn",
  creating: "warn",
  shutting_down: "warn",
  warn: "warn",
  unhealthy: "bad",
  not_ready: "bad",
  error: "bad",
  failed: "bad",
};

const DOT: Record<Tone, string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  bad: "bg-red-500",
  idle: "bg-muted-foreground/60",
};

export function StatusBadge({ status }: { status?: string }) {
  if (!status) return <span className="text-muted-foreground">—</span>;
  const tone = TONES[status.toLowerCase()] ?? "idle";
  return (
    <Badge variant="outline" className="gap-1.5 font-normal">
      <span className={cn("size-1.5 rounded-full", DOT[tone])} />
      {status}
    </Badge>
  );
}
