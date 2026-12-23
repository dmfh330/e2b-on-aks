import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

// Shared look of abuse-monitoring signals (mining and outbound scan detection). "Alert" means a signal that needs
// review now; "watch" is the weaker amber level of the mining score.

export const ALERT_TEXT = "text-red-700 dark:text-red-300";

/** Table row backgrounds. */
export const ALERT_ROW = "border-destructive/30 bg-destructive/10 hover:bg-destructive/15";
export const WATCH_ROW = "border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/15";

/** Notice card tones (Card className). */
export const ALERT_CARD = "bg-destructive/10 ring-destructive/40";
export const WATCH_CARD = "bg-amber-500/10 ring-amber-500/40";

/** Full-width status banner, e.g. "Suspected outbound scanning in the selected window". */
export const ALERT_BANNER = cn("rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-medium", ALERT_TEXT);

export function AlertBadge({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <Badge variant="destructive" className={ALERT_TEXT} title={title}>
      <TriangleAlert aria-hidden="true" /> {children}
    </Badge>
  );
}

export function WatchBadge({ children }: { children: ReactNode }) {
  return (
    <Badge className="border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200">
      <TriangleAlert aria-hidden="true" /> {children}
    </Badge>
  );
}

/** Muted text for states without a signal (no signal, collecting telemetry, audit unavailable, ...). */
export function SignalText({ children }: { children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>;
}
