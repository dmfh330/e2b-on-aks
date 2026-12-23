import { bytes, num } from "@/lib/format";

// Value formatting of the Observability tabs: durations, compact counts, OTel (UCUM) units, percentages and cores.

const DURATION: Record<string, number> = { ns: 1e-9, us: 1e-6, "µs": 1e-6, ms: 1e-3, s: 1 };

export function duration(seconds: number): string {
  const a = Math.abs(seconds);
  if (a === 0) return "0";
  if (a < 1e-6) return `${num(seconds * 1e9, 1)} ns`;
  if (a < 1e-3) return `${num(seconds * 1e6, 1)} µs`;
  if (a < 1) return `${num(seconds * 1e3, 1)} ms`;
  if (a < 120) return `${num(seconds, 2)} s`;
  if (a < 7200) return `${num(seconds / 60, 1)} min`;
  return `${num(seconds / 3600, 1)} h`;
}

/** Compact number: 1.2K, 3.4M. */
export function compact(v: number): string {
  return Math.abs(v) >= 10_000
    ? v.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 })
    : num(v, Math.abs(v) < 10 ? 3 : 1);
}

/** Strips OTel annotation braces: "{connection}" → "connection", "{By}" → "By". */
export function unitName(unit: string): string {
  return unit.replace(/^\{|\}$/g, "").trim();
}

export const isByteUnit = (unit: string) => ["By", "bytes", "byte"].includes(unitName(unit));

/** Formatter for an OTel unit (UCUM): bytes, durations, percentages and dimensionless counts; `perSecond` appends /s. */
export function unitFormat(unit: string, perSecond = false): (v: number) => string {
  const u = unitName(unit);
  const suffix = perSecond ? "/s" : "";
  if (isByteUnit(u)) return (v) => `${bytes(Math.abs(v))}${suffix}`;
  if (u in DURATION) {
    // A per-second rate of a time counter is a utilization: seconds of X per second.
    if (perSecond) return (v) => `${duration(v * DURATION[u])}/s`;
    return (v) => duration(v * DURATION[u]);
  }
  if (u === "%") return (v) => `${num(v, 1)}%${suffix}`;
  return (v) => `${compact(v)}${suffix}`;
}

export const pct = (v: number) => `${num(v, 1)}%`;
/** CPU cores with precision that scales down for small values, so axis ticks like 0.005 / 0.01 stay distinct. */
export const cores = (v: number) => {
  const a = Math.abs(v);
  return `${num(v, a === 0 ? 0 : a < 0.01 ? 4 : a < 0.1 ? 3 : 2)} cores`;
};
