import { badRequest, handle, UpstreamError } from "@/lib/server/http";
import { filter, host, lifecycle, logs, network, options, sandboxes, storage, timeWindow } from "@/lib/server/observability";
import { breakdown, services } from "@/lib/server/otel";
import { egressReview } from "@/lib/server/egress-review";

// Observability data read directly from ClickHouse (read-only user). Sections:
//   options     filter values (templates, sandboxes, services, hosts) seen in the range
//   sandboxes   e2b.sandbox.* gauges aggregated across sandboxes, plus a per-sandbox summary
//   lifecycle   sandbox_events: lifecycle events, kill reasons, execution times
//   host        sandbox_host_stats: cgroup CPU / memory and Firecracker process stats
//   logs        sandbox_logs volume by level and service, most frequent messages
//   network     sandbox_egress decisions and webhook_deliveries
//   storage     table sizes from system.parts
//   services    OpenTelemetry service metrics (database otel)
//   breakdown   one service metric split by an attribute (?metric=&by=&stat=)
// Common query parameters: range, template, sandbox, service, host, level, type.
export const GET = handle(async (req, ctx: RouteContext<"/api/observability/[section]">) => {
  const { section } = await ctx.params;
  const q = new URL(req.url).searchParams;
  const f = (name: string) => filter(q, name);
  if (section === "storage") return storage();
  if (section === "egress-review") return egressReview(q);
  const w = timeWindow(q);
  switch (section) {
    case "options":
      return options(w);
    case "sandboxes":
      return sandboxes(w, f("template"), f("sandbox"));
    case "lifecycle":
      return lifecycle(w, f("template"), f("sandbox"));
    case "host":
      return host(w, f("template"), f("sandbox"), f("type"));
    case "logs":
      return logs(w, f("service"), f("level"), f("sandbox"));
    case "network":
      return network(w, f("template"), f("sandbox"));
    case "services":
      return services(w, f("service"), f("host"));
    case "breakdown": {
      const metric = f("metric");
      if (!metric) throw badRequest("metric is required");
      return breakdown(w, { service: f("service"), host: f("host"), metric, by: f("by"), stat: f("stat") });
    }
    default:
      throw new UpstreamError("Request", 404, `unknown section ${section}`);
  }
});
