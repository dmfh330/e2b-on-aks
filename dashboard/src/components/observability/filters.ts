import type { MetricRange } from "@/lib/types";

/** Dimension filters of the Observability page (string query parameters; '' means "all"). */
export const DIMENSIONS = ["template", "sandbox", "service", "host", "level", "type", "destination", "start", "end"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** Filter state of the Observability page, mirrored in the query string so views can be shared. */
export type Filters = { tab: string; range: MetricRange } & Record<Dimension, string>;

export const TABS = [
  { value: "overview", label: "Overview" },
  { value: "sandboxes", label: "Sandboxes" },
  { value: "lifecycle", label: "Lifecycle" },
  { value: "host", label: "Host" },
  { value: "services", label: "Services" },
  { value: "logs", label: "Logs" },
  { value: "network", label: "Network" },
  { value: "egress-review", label: "Egress review" },
  { value: "storage", label: "Storage" },
] as const;

/** Which filters each tab uses (the filter row only shows those). */
export const TAB_FILTERS: Record<string, (keyof Filters)[]> = {
  overview: ["range"],
  sandboxes: ["range", "template", "sandbox"],
  lifecycle: ["range", "template", "sandbox"],
  host: ["range", "template", "sandbox", "type"],
  services: ["range", "service", "host"],
  logs: ["range", "service", "level", "sandbox"],
  network: ["range", "template", "sandbox"],
  "egress-review": ["range", "destination", "start", "end"],
  storage: [],
};
