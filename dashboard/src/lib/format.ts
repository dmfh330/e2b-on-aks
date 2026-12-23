export function bytes(n: number | undefined): string {
  if (!n) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  // Clamp at 0 so sub-byte values (axis ticks of an all-zero series, averages) stay in bytes.
  const i = Math.max(0, Math.min(Math.floor(Math.log(Math.abs(n)) / Math.log(1024)), units.length - 1));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

export function percent(used: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
}

const rtf = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });

export function relative(iso: string | null | undefined): string {
  if (!iso) return "—";
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), "second");
  if (abs < 3600) {
    const minutes = Math.abs(Math.round(diff / 60));
    const label = `${minutes} ${minutes === 1 ? "min" : "mins"}`;
    return diff > 0 ? `in ${label}` : label;
  }
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86400), "day");
}

export function dateTime(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString("en-US", { hour12: false }) : "—";
}

/** Short name of an Azure resource type, e.g. Microsoft.ContainerService/managedClusters → managedClusters. */
export function shortType(type: string): string {
  return type.split("/").slice(1).join("/") || type;
}

export function num(n: number | undefined, maxFractionDigits = 0): string {
  return n === undefined ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: maxFractionDigits });
}

/** A trailing window in minutes as text: "last hour", "last 6 hours". */
export function lastPeriod(minutes: number): string {
  return minutes === 60 ? "last hour" : `last ${num(minutes / 60, 1)} hours`;
}

/** Axis tick for a unix-second timestamp: clock time for spans up to ~1.5 days, otherwise the date. */
export function timeTick(unix: number, spanSeconds: number, showSeconds = false): string {
  const d = new Date(unix * 1000);
  return spanSeconds <= 36 * 3600
    ? d.toLocaleTimeString("en-US", {
        hour: "2-digit", minute: "2-digit", second: showSeconds ? "2-digit" : undefined, hour12: false,
      })
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Unix seconds as a UTC date and time, e.g. "11/25/2026, 14:05:30"; callers append "UTC". */
export function utcTime(unix: number): string {
  return new Date(unix * 1000).toLocaleString("en-US", { timeZone: "UTC", hour12: false });
}

/** Full timestamp for tooltips and tables, e.g. "Nov 25, 14:05:30". */
export function timeFull(unix: number): string {
  return new Date(unix * 1000).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
