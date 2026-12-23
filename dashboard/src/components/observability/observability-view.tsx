"use client";

import { useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/page-header";
import { RangePicker } from "@/components/range-picker";
import { METRIC_RANGES, type MetricRange, type ObsOptions } from "@/lib/types";
import { type Dimension, DIMENSIONS, type Filters, TAB_FILTERS, TABS } from "./filters";
import { FilterSelect, NotConfigured, type Option, useObs } from "./obs-ui";
import { HostTab } from "./host-tab";
import { LifecycleTab } from "./lifecycle-tab";
import { LogsTab } from "./logs-tab";
import { NetworkTab } from "./network-tab";
import { EgressReviewTab } from "./egress-review-tab";
import { OverviewTab } from "./overview-tab";
import { SandboxesTab } from "./sandboxes-tab";
import { ServicesTab } from "./services-tab";
import { StorageTab } from "./storage-tab";

const LEVELS: Option[] = ["error", "warn", "info", "debug"].map((l) => ({ value: l, label: l.charAt(0).toUpperCase() + l.slice(1) }));
const TYPES: Option[] = [
  { value: "sandbox", label: "Sandbox" },
  { value: "build", label: "Build" },
];

/** Query-string update; '' removes the parameter (the default value). */
type Patch = Partial<Record<keyof Filters, string>>;

function useFilters(): [Filters, (patch: Patch) => void] {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const get = (k: keyof Filters) => sp.get(k) ?? "";
  const range = get("range") as MetricRange;
  const tab = get("tab");
  const f: Filters = {
    tab: TABS.some((t) => t.value === tab) ? tab : "overview",
    range: METRIC_RANGES.includes(range) ? range : "24h",
    ...(Object.fromEntries(DIMENSIONS.map((k) => [k, get(k)])) as Record<Dimension, string>),
  };
  const set = useCallback(
    (patch: Patch) => {
      const next = new URLSearchParams(sp.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [sp, router, pathname],
  );
  return [f, set];
}

/** Observability page body; filter state lives in the query string (?tab=&range=&template=…) so views can be shared. */
export function ObservabilityView() {
  const [f, set] = useFilters();
  const opts = useObs<ObsOptions>("options", { range: f.range }, 60_000);
  const o = opts.data;
  const shown = TAB_FILTERS[f.tab] ?? [];
  const has = (k: keyof Filters) => shown.includes(k);
  const active = shown.filter((k) => k !== "range" && f[k]);
  // The Logs tab filters on the service that wrote the line (sandbox_logs.service), the Services tab on the
  // OTel service.name; both share the "service" query parameter.
  const services = f.tab === "logs" ? (o?.logServices ?? []) : (o?.services ?? []);
  const needsClickHouse = f.tab !== "overview";
  // Filters the next tab does not use are dropped; "service" too between Logs and Services (different value sets).
  const switchTab = (tab: string) => {
    const keep = TAB_FILTERS[tab] ?? [];
    const patch: Patch = { tab: tab === "overview" ? "" : tab };
    for (const k of DIMENSIONS)
      if (!keep.includes(k) || (k === "service" && (tab === "logs") !== (f.tab === "logs"))) patch[k] = "";
    set(patch);
  };

  return (
    <>
      <PageHeader
        title="Observability"
        description="Sandbox resource usage, lifecycle, host accounting, service metrics and logs from the E2B ClickHouse tables"
      />

      <Tabs value={f.tab} onValueChange={(v) => switchTab(v as string)}>
        {/* Scrolls sideways on narrow screens instead of wrapping; the padding keeps the active underline visible. */}
        <div className="-mx-1 overflow-x-auto px-1 pb-1.5">
          <TabsList variant="line" className="w-max">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className="flex-none">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {has("range") && !(f.tab === "egress-review" && (f.start || f.end)) && (
            <RangePicker value={f.range} onChange={(r) => set({ range: r === "24h" ? "" : r })} />
          )}
          {has("template") && (
            <FilterSelect
              label="Template"
              value={f.template}
              onChange={(v) => set({ template: v })}
              allLabel="All templates"
              options={(o?.templates ?? []).map((t) => ({ value: t.key, label: t.label ?? t.key, hint: String(t.value) }))}
            />
          )}
          {has("sandbox") && (
            <FilterSelect
              label="Sandbox"
              value={f.sandbox}
              onChange={(v) => set({ sandbox: v })}
              allLabel="All sandboxes"
              options={(o?.sandboxes ?? []).map((s) => ({ value: s }))}
            />
          )}
          {has("service") && (
            <FilterSelect
              label="Service"
              value={f.service}
              onChange={(v) => set({ service: v })}
              allLabel="All services"
              options={services.map((s) => ({ value: s }))}
            />
          )}
          {has("host") && (
            <FilterSelect
              label="Node"
              value={f.host}
              onChange={(v) => set({ host: v })}
              allLabel="All nodes"
              options={(o?.hosts ?? []).map((h) => ({ value: h }))}
            />
          )}
          {has("level") && (
            <FilterSelect label="Level" value={f.level} onChange={(v) => set({ level: v })} allLabel="All levels" options={LEVELS} />
          )}
          {has("type") && (
            <FilterSelect label="VM type" value={f.type} onChange={(v) => set({ type: v })} allLabel="All types" options={TYPES} />
          )}
          {active.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => set(Object.fromEntries(active.map((k) => [k, ""])))}>
              <RotateCcw />
              Reset filters
            </Button>
          )}
        </div>

        {TABS.map((t) => (
          <TabsContent key={t.value} value={t.value} className="mt-4 flex flex-col gap-4">
            {t.value !== f.tab ? null : needsClickHouse && o && !o.enabled ? (
              <NotConfigured />
            ) : t.value === "egress-review" ? (
              <EgressReviewTab f={f} set={set} />
            ) : (
              <TabBody f={f} opts={o} />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}

function TabBody({ f, opts }: { f: Filters; opts?: ObsOptions }) {
  switch (f.tab) {
    case "sandboxes":
      return <SandboxesTab f={f} opts={opts} />;
    case "lifecycle":
      return <LifecycleTab f={f} opts={opts} />;
    case "host":
      return <HostTab f={f} opts={opts} />;
    case "services":
      return <ServicesTab f={f} />;
    case "logs":
      return <LogsTab f={f} />;
    case "network":
      return <NetworkTab f={f} />;
    case "storage":
      return <StorageTab />;
    default:
      return <OverviewTab range={f.range} />;
  }
}
