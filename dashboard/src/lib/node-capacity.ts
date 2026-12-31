import type { E2BNode } from "./types";

type Capacity = Pick<E2BNode["metrics"], "allocatedMemoryBytes" | "hugePagesTotal" | "hugePagesUsed" |
  "hugePagesReserved" | "hugePageSizeBytes">;

// Match the autoscaler's demand calculation. Avoid counting the same memory twice.
export function capacity(metrics: Capacity) {
  const total = metrics.hugePagesTotal * metrics.hugePageSizeBytes;
  const used = (metrics.hugePagesUsed + (metrics.hugePagesReserved ?? 0)) * metrics.hugePageSizeBytes;
  const demand = Math.max(metrics.allocatedMemoryBytes, used);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(demand) || demand < 0) return null;
  return { total, demand, available: Math.max(0, total - demand) };
}

export function readyCapacity(nodes: { status: E2BNode["status"]; metrics: Capacity }[]) {
  const ready = nodes.filter((n) => n.status === "ready");
  let available = 0;
  let largest = 0;
  for (const n of ready) {
    const c = capacity(n.metrics);
    if (!c) return { count: ready.length, available: null, largest: null };
    available += c.available;
    largest = Math.max(largest, c.available);
  }
  return { count: ready.length, available, largest };
}

export function managedStandby(node: Pick<E2BNode, "status" | "statusOwner">) {
  return node.status === "standby" && !!node.statusOwner;
}
